import {
  Injectable,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Session, SessionStatus } from './entities/session.entity';
import { QuestionAnswerKey } from './entities/question-answer-key.entity';
import { UserAnswer } from './entities/user-answer.entity';
import { SessionDetailsDto } from './dto/session-details.dto';
import { GeminiService } from '../gemini/gemini.service';
import * as crypto from 'crypto';
import { NotificationsService } from '../notifications/notifications.service';
import {
  EngagementMode,
  ENGAGEMENT_MODE_CONFIG,
  getEngagementMode,
} from './engagement-mode.config';
import { UsersService } from '../users/users.service';
import { SoulSpace } from '../soul-space/entities/soul-space.entity';

interface QuestionData {
  question: string;
  modelAnswer: string;
  scoring: Record<string, number>;
  aiFeedback: string;
  spiritSuggestions?: string[];
}

interface TopicContext {
  soulSpaceName?: string;
  vibeName?: string;
  vibeDescription?: string;
}

interface QuestionGenerationBatchFailure {
  sessionId: string;
  session: Session;
  mode: EngagementMode;
  topicContext: TopicContext;
  firstQuestionNumber: number;
  expectedCount: number;
  prompt: string;
  rawResponse: string;
  parsedQuestions: QuestionData[];
  durationMs: number;
}

const MAX_LOGGED_PAYLOAD_LENGTH = 20000;

const DIFFICULTY_DEFINITIONS = {
  SEEKER: {
    description: 'Simple, thoughtful, easy reflection',
    level: 'Upper Elementary Level (Grade 4–5)',
    goal: 'Simple thoughtful reflection',
  },
  SCHOLAR: {
    description: 'Clear analytical thinking with simple depth',
    level: 'Middle School Level (Grade 6–8)',
    goal: 'Clear analytical thinking',
  },
  SAGE: {
    description: 'Advanced philosophical and abstract reasoning',
    level: 'College / Adult Level Postsecondary',
    goal: 'Advanced philosophical exploration',
  },
  LUMINARY: {
    description:
      'Mature reasoning, deeper reflection, and stronger intellectual discussion',
    level: 'High School Level (Grade 9–12)',
    goal: 'Mature intellectual reflection',
  },
};

const QUESTION_GENERATION_BATCH_SIZE = 10;
const QUESTION_GENERATION_MAX_CONCURRENCY = 5;

// The AI does not always reproduce the separator with the exact same length,
// so match any run of the box-drawing character rather than one fixed string.
const QUESTION_BLOCK_SEPARATOR_PATTERN = /^\s*[═]{3,}\s*$/m;
// Accept "Q1:", "**Q1:**", "Q1." and similar variants the model may return.
const QUESTION_HEADER_PATTERN = /^[ \t>*_#-]*Q[ \t]*\d+[ \t]*[.:)]/i;

@Injectable()
export class GameSessionService {
  private readonly logger = new Logger(GameSessionService.name);

  constructor(
    @InjectModel(Session.name) private sessionModel: Model<Session>,
    @InjectModel(QuestionAnswerKey.name)
    private questionAnswerKeyModel: Model<QuestionAnswerKey>,
    private geminiService: GeminiService,
    private usersService: UsersService,
    @InjectModel(UserAnswer.name) private userAnswerModel: Model<UserAnswer>,
    private notificationsService: NotificationsService,
    @Optional()
    @InjectModel(SoulSpace.name)
    private readonly soulSpaceModel?: Model<SoulSpace>,
  ) {}

  async createSessionDetails(
    userId: string,
    dto: SessionDetailsDto,
  ): Promise<Session> {
    const userObjectId = new Types.ObjectId(userId);
    const user = await this.usersService.findById(userId);
    let shareCode: string;
    do {
      const bytes = crypto.randomBytes(6);
      shareCode = '';
      for (let i = 0; i < bytes.length; i++) {
        shareCode += (bytes[i] % 10).toString();
      }
    } while (
      await this.sessionModel.exists({
        $or: [
          { shareCode },
          { joinCode: shareCode, joinCodeExpiresAt: { $gt: new Date() } },
        ],
      })
    );

    const newSession = new this.sessionModel({
      userId: userObjectId,
      hostId: userObjectId,
      participants: [userObjectId],
      participantsInfo: [
        {
          userId: userObjectId,
          displayName: user?.username || user?.fullName || 'Host',
          shareResults: true,
          answersSubmitted: 0,
          skippedQuestions: [],
          isCompleted: false,
        },
      ],
      shareCode,
      ...dto,
    });
    return await newSession.save();
  }

  async generateJoinCode(sessionId: string): Promise<string> {
    const session = await this.sessionModel.findById(sessionId);
    if (!session) {
      throw new HttpException('Session not found', HttpStatus.NOT_FOUND);
    }
    if (session.status === SessionStatus.COMPLETED) {
      throw new HttpException(
        'This session has ended and is no longer accepting players',
        HttpStatus.BAD_REQUEST,
      );
    }

    let code = '';
    let isShareCode = false;
    do {
      const bytes = crypto.randomBytes(6);
      code = '';
      for (let i = 0; i < bytes.length; i++) {
        code += (bytes[i] % 10).toString();
      }
      isShareCode = Boolean(
        await this.sessionModel.exists({ shareCode: code }),
      );
    } while (isShareCode);

    const ttl = parseInt(process.env.JOIN_CODE_TTL_MINUTES || '15', 10);
    session.joinCode = code;
    session.joinCodeExpiresAt = new Date(Date.now() + ttl * 60 * 1000);
    await session.save();

    return code;
  }

  async validateJoinCode(code: string): Promise<Session> {
    const session =
      (await this.sessionModel.findOne({ shareCode: code })) ||
      (await this.sessionModel.findOne({
        joinCode: code,
        joinCodeExpiresAt: { $gt: new Date() },
      }));

    if (!session) {
      throw new HttpException(
        'Invalid or expired join code',
        HttpStatus.BAD_REQUEST,
      );
    }

    return session;
  }

  async generateQuestionsFromSession(sessionId: string): Promise<Session> {
    try {
      const session = await this.sessionModel.findById(sessionId);
      if (!session) {
        throw new HttpException('Session not found', HttpStatus.NOT_FOUND);
      }

      const mode = getEngagementMode(session.engagementMode);
      const topicContext = await this.resolveTopicContext(
        session.soulSpace,
        session.vibe,
      );
      const batches = Array.from(
        {
          length: Math.ceil(
            session.noOfQuestions / QUESTION_GENERATION_BATCH_SIZE,
          ),
        },
        (_, index) => {
          const firstQuestionNumber =
            index * QUESTION_GENERATION_BATCH_SIZE + 1;
          const questionCount = Math.min(
            QUESTION_GENERATION_BATCH_SIZE,
            session.noOfQuestions - index * QUESTION_GENERATION_BATCH_SIZE,
          );
          return { firstQuestionNumber, questionCount };
        },
      );
      const generatedBatches: QuestionData[][] = [];
      for (
        let index = 0;
        index < batches.length;
        index += QUESTION_GENERATION_MAX_CONCURRENCY
      ) {
        const batchResults = await Promise.all(
          batches
            .slice(index, index + QUESTION_GENERATION_MAX_CONCURRENCY)
            .map(async ({ firstQuestionNumber, questionCount }) => {
              const prompt = this.buildPrompt(
                session,
                questionCount,
                firstQuestionNumber,
                topicContext,
              );
              const batchStartedAt = Date.now();

              this.logger.log(
                `[QuestionGeneration] batch started ${JSON.stringify({
                  sessionId,
                  batchStart: firstQuestionNumber,
                  expectedCount: questionCount,
                  promptLength: prompt.length,
                })}`,
              );

              const generatedContent =
                await this.geminiService.generateContent(prompt);
              const questions = this.parseQuestionsWithScoring(
                generatedContent,
                mode,
              );
              const durationMs = Date.now() - batchStartedAt;

              if (questions.length !== questionCount) {
                this.logQuestionGenerationMismatch({
                  sessionId,
                  session,
                  mode,
                  topicContext,
                  firstQuestionNumber,
                  expectedCount: questionCount,
                  prompt,
                  rawResponse: generatedContent,
                  parsedQuestions: questions,
                  durationMs,
                });
                throw new HttpException(
                  'Unable to generate questions right now. Please try again.',
                  HttpStatus.BAD_GATEWAY,
                );
              }

              this.logger.log(
                `[QuestionGeneration] batch completed ${JSON.stringify({
                  sessionId,
                  batchStart: firstQuestionNumber,
                  expectedCount: questionCount,
                  receivedCount: questions.length,
                  responseLength: generatedContent.length,
                  durationMs,
                })}`,
              );

              return questions;
            }),
        );
        generatedBatches.push(...batchResults);
      }
      const fullQuestions = generatedBatches.flat();

      if (fullQuestions.length === 0) {
        throw new HttpException(
          'Failed to parse questions from AI response',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      await this.questionAnswerKeyModel.insertMany(
        fullQuestions.map((q, index) => ({
          sessionId: session._id,
          questionNumber: index + 1,
          modelAnswer: q.modelAnswer,
          scoring: q.scoring,
          aiFeedback: q.aiFeedback,
          spiritSuggestions: q.spiritSuggestions || [],
        })),
      );

      const simpleQuestions = fullQuestions.map((q, index) => ({
        questionNumber: index + 1,
        question: q.question,
        spiritSuggestions: q.spiritSuggestions || [],
      }));

      session.questions = simpleQuestions;
      session.status = SessionStatus.QUESTIONS_GENERATED;
      session.turnOrder = [...session.participants];
      session.currentTurnIndex = 0;
      await session.save();

      this.logger.log(
        `[QuestionGeneration] session completed ${JSON.stringify({
          sessionId,
          questionCount: simpleQuestions.length,
          soulSpace: session.soulSpace,
          vibe: session.vibe,
          difficultyLevel: session.difficultyLevel,
          engagementMode: session.engagementMode,
        })}`,
      );

      return session;
    } catch (error) {
      const err = error as Error;
      this.logger.error(
        `[QuestionGeneration] session failed ${JSON.stringify({
          sessionId,
          error: err?.message,
          name: err?.name,
          status:
            error instanceof HttpException ? error.getStatus() : undefined,
          stack: err?.stack,
        })}`,
      );
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        'Unable to generate questions right now. Please try again.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Logs everything needed to understand why a batch produced fewer parsed
   * questions than requested: the session configuration, the exact prompt sent
   * to Gemini, the raw AI response, and the questions that did parse.
   */
  private logQuestionGenerationMismatch(
    details: QuestionGenerationBatchFailure,
  ): void {
    const payload = {
      event: 'question_generation_batch_mismatch',
      timestamp: new Date().toISOString(),
      durationMs: details.durationMs,
      sessionId: details.sessionId,
      batch: {
        firstQuestionNumber: details.firstQuestionNumber,
        expectedCount: details.expectedCount,
        receivedCount: details.parsedQuestions.length,
        missingCount: Math.max(
          0,
          details.expectedCount - details.parsedQuestions.length,
        ),
      },
      sessionConfig: {
        id: details.session._id?.toString(),
        soulSpace: details.session.soulSpace,
        vibe: details.session.vibe,
        difficultyLevel: details.session.difficultyLevel,
        engagementMode: details.session.engagementMode,
        engagement: details.session.engagement,
        noOfQuestions: details.session.noOfQuestions,
        status: details.session.status,
        isLive: details.session.isLive,
      },
      resolvedEngagementMode: details.mode,
      topicContext: details.topicContext,
      requestPayload: {
        promptLength: details.prompt.length,
        prompt: this.truncateForLog(details.prompt),
      },
      aiResponsePayload: {
        contentLength: details.rawResponse.length,
        content: this.truncateForLog(details.rawResponse),
      },
      parsedQuestions: details.parsedQuestions.map((question, index) => ({
        index: index + 1,
        questionNumber: details.firstQuestionNumber + index,
        question: question.question,
        modelAnswer: question.modelAnswer,
        scoring: question.scoring,
        aiFeedback: question.aiFeedback,
        spiritSuggestions: question.spiritSuggestions || [],
      })),
    };

    this.logger.error(
      `Question generation batch mismatch: ${JSON.stringify(payload)}`,
    );
  }

  private truncateForLog(
    value: string | undefined,
    maxLength = MAX_LOGGED_PAYLOAD_LENGTH,
  ): string {
    if (!value) return '';
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength)}... [truncated ${
      value.length - maxLength
    } chars]`;
  }

  /**
   * Look up the selected soul space and vibe so the prompt can use the vibe's
   * real description instead of just its name. This is what keeps questions
   * on-subject (e.g. "Biology" rather than generic "social life").
   */
  private async resolveTopicContext(
    soulSpace: string,
    vibe: string,
  ): Promise<TopicContext> {
    const context: TopicContext = {
      soulSpaceName: soulSpace,
      vibeName: vibe,
    };

    if (!this.soulSpaceModel) {
      return context;
    }

    const escapeRegex = (value: string) =>
      value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const vibePattern = new RegExp(`^${escapeRegex(vibe.trim())}$`, 'i');

    try {
      const soulSpaceFilter: Record<string, any> = {
        name: new RegExp(`^${escapeRegex(soulSpace.trim())}$`, 'i'),
      };
      if (Types.ObjectId.isValid(soulSpace)) {
        soulSpaceFilter.$or = [
          { name: soulSpaceFilter.name },
          { _id: new Types.ObjectId(soulSpace) },
        ];
        delete soulSpaceFilter.name;
      }

      let soulSpaceDoc = await this.soulSpaceModel
        .findOne(soulSpaceFilter)
        .lean()
        .exec();

      let vibeDoc = soulSpaceDoc?.vibes?.find(
        (v) => v.name?.trim().toLowerCase() === vibe.trim().toLowerCase(),
      );

      // The selected vibe may belong to a different soul space entry; search
      // every soul space by vibe name before falling back to the raw name.
      if (!vibeDoc) {
        const candidates = await this.soulSpaceModel
          .find({ 'vibes.name': vibePattern })
          .lean()
          .exec();
        for (const candidate of candidates) {
          const match = candidate.vibes?.find(
            (v) => v.name?.trim().toLowerCase() === vibe.trim().toLowerCase(),
          );
          if (match) {
            soulSpaceDoc = soulSpaceDoc ?? candidate;
            vibeDoc = match;
            break;
          }
        }
      }

      return {
        soulSpaceName: soulSpaceDoc?.name || soulSpace,
        vibeName: vibeDoc?.name || vibe,
        vibeDescription: vibeDoc?.description?.trim() || undefined,
      };
    } catch {
      // Never let a lookup failure break question generation.
      return context;
    }
  }

  private buildPrompt(
    session: Session,
    questionCount = session.noOfQuestions,
    firstQuestionNumber = 1,
    topicContext: TopicContext = {},
  ): string {
    const mode = getEngagementMode(session.engagementMode);
    const config = ENGAGEMENT_MODE_CONFIG[mode];

    const soulSpaceName = topicContext.soulSpaceName || session.soulSpace;
    const vibeName = topicContext.vibeName || session.vibe;
    const vibeDescription = topicContext.vibeDescription;
    const vibeLabel = vibeDescription
      ? `"${vibeName}" (${vibeDescription})`
      : `"${vibeName}"`;

    const scoringFormat = config.parameters
      .map((p) => `${p.name}: [X]/10`)
      .join(' | ');

    const scoringRequirements = config.parameters
      .map((p) => `- ${p.name}: ${p.description} (0-10)`)
      .join('\n   ');

    const difficulty = (session.difficultyLevel?.toUpperCase() ||
      'SEEKER') as keyof typeof DIFFICULTY_DEFINITIONS;
    const diffDef =
      DIFFICULTY_DEFINITIONS[difficulty] || DIFFICULTY_DEFINITIONS.SEEKER;

    return `You are an expert educational content creator specialising in "${vibeName}". Generate exactly ${questionCount} profound, thought-provoking questions for the Soul Card Game, numbered ${firstQuestionNumber} through ${firstQuestionNumber + questionCount - 1}.

SESSION PARAMETERS:
- Soul Space (thematic lens): ${soulSpaceName}
- Vibe/Domain (the SUBJECT MATTER): ${vibeLabel}
- Difficulty Level: ${session.difficultyLevel} (${diffDef.goal})
- Intellectual Depth: ${diffDef.level}
- Target Tone: ${diffDef.description}
- Engagement Mode: ${session.engagementMode}
- Engagement Type: ${session.engagement}
- Guidance Layer: ${config.guidanceLayer}

TOPIC FOCUS — THIS IS THE MOST IMPORTANT REQUIREMENT:
- The subject of every question MUST be "${vibeName}"${vibeDescription ? ` — ${vibeDescription}` : ''}.
- Every question must use concrete concepts, terminology, examples, scenarios, or dilemmas that clearly belong to "${vibeName}".
- The Soul Space "${soulSpaceName}" only provides the lens/perspective. It must NEVER replace, dilute, or override the subject "${vibeName}".
- Do NOT drift into generic social-life, relationship, career, or self-help questions unless the connection to "${vibeName}" is explicit and central.
- A reader must be able to identify the subject as "${vibeName}" from the question alone, without seeing the session settings.
- Cover a range of sub-topics within "${vibeName}" so the full set feels comprehensive and specific.

For EACH question, provide in this EXACT format:

═══════════════════════════════════════
Q[number]:
[THE QUESTION]
MODEL ANSWER:
[A comprehensive, authentic model answer demonstrating depth and vulnerability aligned with ${config.guidanceLayer} style, grounded in "${vibeName}". 3-5 sentences that show real insight]
SCORING:
${scoringFormat}
AI FEEDBACK:
"[2-3 sentences of qualitative feedback on what makes this response strong, highlighting the most valuable insights]"
SPIRIT SUGGESTIONS:
- Provide exactly 3 short, supportive suggestions (1–2 sentences each). These are precomputed when questions are created and will be shown while the user types. Do NOT reference the user's current answer or require runtime checks. Tailor each suggestion to the question (reflective → feelings/examples/lesson; factual → reasoning/example; creative → sensory/emotional angle).
═══════════════════════════════════════

QUALITY REQUIREMENTS:
1. Each question should be:
   - Thought-provoking and open-ended
   - Appropriate for ${session.difficultyLevel} difficulty (${diffDef.level}: ${diffDef.description})
   - Explicitly grounded in the "${vibeName}" subject${vibeDescription ? ` (${vibeDescription})` : ''}
   - Viewed through the "${soulSpaceName}" soul space lens
   - Encouraging ${session.engagement} engagement
   - Free of generic filler that could apply to any topic

2. Model answers should:
   - Demonstrate genuine reflection and ${mode} goals
   - Show personal insight balanced with practical wisdom
   - Be authentic and vulnerable, not generic
   - Connect to the question meaningfully and stay inside "${vibeName}"

3. Scoring should follow these criteria for ${mode}:
   ${scoringRequirements}
   - Range: Mostly 8-10, with variety

4. AI Feedback should:
   - Highlight the strongest elements
   - Show what makes the answer valuable in the context of ${mode}
   - Be encouraging and specific
   - Reference exact phrases when possible

Generate exactly ${questionCount} questions now, numbered consecutively from ${firstQuestionNumber}. Ensure each follows the format exactly.`;
  }

  private parseQuestionsWithScoring(
    content: string,
    mode: EngagementMode,
  ): QuestionData[] {
    const questions: QuestionData[] = [];
    const blocks = this.splitQuestionBlocks(content);

    for (const block of blocks) {
      if (!block.trim()) continue;

      try {
        const questionData = this.parseQuestionBlock(block, mode);
        if (questionData) {
          questions.push(questionData);
        }
      } catch (error) {
        console.error('Error parsing question block:', error.message);
      }
    }

    return questions;
  }

  /**
   * Split the AI response into individual question blocks. Question headers
   * ("Q1:", "**Q2:**", ...) are the most reliable boundary because the model
   * always numbers its questions even when it changes the separator length or
   * formatting. If headers are missing, fall back to the separator line.
   */
  private splitQuestionBlocks(content: string): string[] {
    const byHeader = this.splitByQuestionHeaders(content);
    if (byHeader.length > 1) {
      return byHeader;
    }

    const bySeparator = content
      .split(QUESTION_BLOCK_SEPARATOR_PATTERN)
      .map((block) => block.trim())
      .filter((block) => block.length > 0);
    if (bySeparator.length > 0) {
      return bySeparator;
    }

    return content.trim() ? [content.trim()] : [];
  }

  private splitByQuestionHeaders(content: string): string[] {
    const headerPattern = new RegExp(QUESTION_HEADER_PATTERN.source, 'gmi');
    const headers = [...content.matchAll(headerPattern)];
    if (headers.length < 2) {
      return [];
    }

    return headers.map((match, index) => {
      const start = match.index ?? 0;
      const end =
        index + 1 < headers.length
          ? (headers[index + 1].index ?? content.length)
          : content.length;
      return content.slice(start, end);
    });
  }

  private parseQuestionBlock(
    block: string,
    mode: EngagementMode,
  ): QuestionData | null {
    const config = ENGAGEMENT_MODE_CONFIG[mode];
    const lines = block.split('\n').map((line) => line.trim());

    let question = '';
    let modelAnswer = '';
    const scoring: Record<string, number> = {};
    let aiFeedback = '';
    let spiritSuggestions: string[] = [];

    let currentSection = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (QUESTION_HEADER_PATTERN.test(line)) {
        currentSection = 'question_header';
        continue;
      }

      if (line.includes('MODEL ANSWER:')) {
        currentSection = 'model_answer';
        continue;
      }

      if (line.includes('SCORING:')) {
        currentSection = 'scoring';
        // Dynamic scoring parsing
        config.parameters.forEach((p) => {
          const regex = new RegExp(`${p.name}:\\s*(\\d+)`, 'i');
          const match = line.match(regex);
          if (match) {
            scoring[p.name.toLowerCase()] = parseInt(match[1], 10);
          }
        });
        continue;
      }

      if (line.includes('AI FEEDBACK:')) {
        currentSection = 'ai_feedback';
        continue;
      }

      if (line.includes('SPIRIT SUGGESTIONS:')) {
        currentSection = 'spirit_suggestions';
        continue;
      }

      if (currentSection === 'question_header' && line) {
        question = line;
        currentSection = 'question';
      } else if (currentSection === 'question' && line && line.length > 0) {
        if (!question.includes('?')) {
          question = line;
        }
      } else if (currentSection === 'model_answer' && line && line.length > 0) {
        modelAnswer = modelAnswer ? modelAnswer + ' ' + line : line;
      } else if (currentSection === 'ai_feedback' && line && line.length > 0) {
        const cleanedLine = line.replace(/^["']|["']$/g, '');
        aiFeedback = aiFeedback ? aiFeedback + ' ' + cleanedLine : cleanedLine;
      } else if (
        currentSection === 'spirit_suggestions' &&
        line &&
        line.length > 0
      ) {
        // Accept lines that are numbered or prefixed with '-' or plain lines
        const cleaned = line
          .replace(/^\d+\.?\s*-?\s*/g, '')
          .replace(/^[-\*]\s*/, '')
          .trim();
        if (cleaned) spiritSuggestions.push(cleaned);
      }
    }

    if (question && modelAnswer) {
      // Set defaults for missing scoring
      config.parameters.forEach((p) => {
        const key = p.name.toLowerCase();
        if (scoring[key] === undefined || scoring[key] === 0) {
          scoring[key] = 7;
        }
      });

      if (!aiFeedback) {
        aiFeedback =
          'This response shows thoughtful consideration of the topic.';
      }

      return {
        question: question.trim(),
        modelAnswer: modelAnswer.trim(),
        scoring,
        aiFeedback: aiFeedback.trim(),
        spiritSuggestions: spiritSuggestions.slice(0, 3),
      };
    }

    return null;
  }

  async endSession(sessionId: string, userId: string): Promise<Session> {
    const session = await this.sessionModel.findById(sessionId);
    if (!session) {
      throw new HttpException('Session not found', HttpStatus.NOT_FOUND);
    }

    const isHost = session.hostId.toString() === userId;
    const isParticipant = session.participants.some(
      (participantId) => participantId.toString() === userId,
    );

    if (!isHost && !isParticipant) {
      throw new HttpException(
        'You are not a participant in this session',
        HttpStatus.FORBIDDEN,
      );
    }

    if (isHost || isParticipant) {
      session.status = SessionStatus.COMPLETED;

      const participantIndex = session.participantsInfo.findIndex(
        (p) => p.userId.toString() === userId,
      );

      if (participantIndex === -1) {
        session.participantsInfo.push({
          userId: new Types.ObjectId(userId),
          displayName: 'Player',
          answersSubmitted: await this.questionAnswerKeyModel.countDocuments({
            sessionId: new Types.ObjectId(sessionId),
          }),
          skippedQuestions: [],
          isCompleted: true,
          completedAt: new Date(),
        });
      } else {
        if (session.participantsInfo[participantIndex].isCompleted) {
          throw new HttpException(
            'You have already completed this session',
            HttpStatus.BAD_REQUEST,
          );
        }
        session.participantsInfo[participantIndex].isCompleted = true;
        session.participantsInfo[participantIndex].completedAt ??= new Date();
      }

      const savedSession = await session.save();
      await this.notifySessionEnded(
        savedSession,
        isHost ? 'host' : 'participant',
      );
      return savedSession;
    }

    // Check if ALL participants have completed
    const allCompleted = session.participantsInfo.every((p) => p.isCompleted);
    if (allCompleted && session.participantsInfo.length > 0) {
      session.status = SessionStatus.COMPLETED;
    }

    const savedSession = await session.save();
    if (savedSession.status === SessionStatus.COMPLETED) {
      await this.notifySessionEnded(savedSession, 'completed');
    }

    return savedSession;
  }

  private async notifySessionEnded(
    session: Session,
    endedBy: 'host' | 'participant' | 'completed',
  ): Promise<void> {
    try {
      const participantIds = session.participants.map((id) => id.toString());
      const recipients = await this.usersService.findByIds(participantIds);

      const message =
        endedBy === 'host'
          ? 'The host has ended the Soul Card session.'
          : endedBy === 'participant'
            ? 'A participant has ended the Soul Card session.'
            : 'All participants have completed the Soul Card session.';

      await Promise.allSettled(
        recipients.flatMap((user) =>
          this.usersService.getFcmTokens(user).map((token) =>
            this.notificationsService.sendPushNotification(
              token,
              'Session ended',
              message,
              {
                type: 'session_ended',
                sessionId: session._id.toString(),
                endedBy:
                  endedBy === 'host'
                    ? 'host'
                    : endedBy === 'participant'
                      ? 'participant'
                      : 'all_completed',
              },
            ),
          ),
        ),
      );
    } catch (error) {
      console.error(
        'Failed to send session-ended notifications:',
        error.message,
      );
    }
  }

  async getSessionById(sessionId: string): Promise<any> {
    const session = await this.sessionModel.findById(sessionId);
    if (!session) {
      throw new HttpException('Session not found', HttpStatus.NOT_FOUND);
    }

    const participantsInfo = session.participantsInfo || [];
    const userIds = participantsInfo.map((p) => p.userId.toString());
    const users = await this.usersService.findByIds(userIds);
    const userMap = new Map(
      users.map((u) => [
        u._id.toString(),
        {
          profileImage: u.profileImage || null,
          fcmToken: u.fcmToken || null,
        },
      ]),
    );

    const sessionObj = session.toObject();
    sessionObj.participantsInfo = sessionObj.participantsInfo.map((p: any) => {
      const userMeta = userMap.get(p.userId.toString()) || {
        profileImage: null,
        fcmToken: null,
      };
      return {
        ...p,
        profileImage: userMeta.profileImage,
        deviceToken: userMeta.fcmToken,
      };
    });

    return sessionObj;
  }

  async getSessionsByUser(
    userId: string,
    options: { limit?: number; skip?: number } = {},
  ): Promise<any[]> {
    const userObjectId = new Types.ObjectId(userId);
    const limit = options.limit && options.limit > 0 ? options.limit : 50;
    const skip = options.skip && options.skip > 0 ? options.skip : 0;

    const sessions = await this.sessionModel
      .find({ $or: [{ hostId: userObjectId }, { participants: userObjectId }] })
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();

    const sessionIds = sessions.map((session: any) => session._id);
    const answers = sessionIds.length
      ? await this.userAnswerModel
          .find({
            sessionId: { $in: sessionIds },
            playerId: userObjectId,
          })
          .sort({ questionNumber: 1 })
          .lean()
          .exec()
      : [];

    const answersBySession = answers.reduce(
      (acc: Record<string, any[]>, answer: any) => {
        const sessionId = answer.sessionId?.toString();
        if (!sessionId) {
          return acc;
        }

        if (!acc[sessionId]) {
          acc[sessionId] = [];
        }

        acc[sessionId].push({
          questionNumber: answer.questionNumber,
          question: answer.question,
          answer: answer.userAnswer,
          modelAnswer: answer.modelAnswer,
        });

        return acc;
      },
      {},
    );

    // Collect unique userIds from all sessions to enrich participant metadata in one query
    const allUserIds = Array.from(
      new Set(
        sessions.flatMap((s: any) =>
          (s.participantsInfo || []).map((p: any) => p.userId.toString()),
        ),
      ),
    );

    const users = allUserIds.length
      ? await this.usersService.findByIds(allUserIds)
      : [];
    const userMap = new Map(
      users.map((u) => [
        u._id.toString(),
        { profileImage: u.profileImage || null, fcmToken: u.fcmToken || null },
      ]),
    );

    return sessions.map((sessionObj: any) => {
      const enrichedParticipants = (sessionObj.participantsInfo || []).map(
        (p: any) => {
          const userMeta = userMap.get(p.userId.toString()) || {
            profileImage: null,
            fcmToken: null,
          };
          return {
            ...p,
            profileImage: userMeta.profileImage,
            deviceToken: userMeta.fcmToken,
          };
        },
      );

      return {
        _id: sessionObj._id,
        soulSpace: sessionObj.soulSpace,
        vibe: sessionObj.vibe,
        status: sessionObj.status,
        noOfQuestions: sessionObj.noOfQuestions,
        engagement: sessionObj.engagement,
        engagementMode: sessionObj.engagementMode,
        hostId: sessionObj.hostId,
        participants: enrichedParticipants,
        participantsInfo: enrichedParticipants,
        questions: sessionObj.questions || [],
        questionAnswers: answersBySession[sessionObj._id?.toString()] || [],
        createdAt: sessionObj.createdAt,
        updatedAt: sessionObj.updatedAt,
      };
    });
  }
}
