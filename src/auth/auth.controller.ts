import {
  Controller,
  Post,
  Body,
  ValidationPipe,
  UseGuards,
  Get,
  Request,
  Patch,
  Delete,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import * as fs from 'fs';
import { extname, join } from 'path';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
} from '@nestjs/swagger';
import { AuthService } from './auth.service';
import {
  LoginDto,
  SignupDto,
  ForgotPasswordDto,
  VerifyResetOtpDto,
  ResetPasswordDto,
  EditProfileDto,
  ChangePasswordDto,
  DeleteAccountDto,
  VerifyEmailDto,
  ResendOtpDto,
} from './dto';
import { RefreshTokenDto } from './dto/auth-response.dto';
import { JwtGuard } from './guards/jwt.guard';

// Supabase removed: images saved to local `uploads` directory

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * POST /auth/login
   * Login endpoint - returns JWT tokens
   */
  @ApiOperation({
    summary: 'User login',
    description:
      'Authenticate user with email and password. Returns access and refresh tokens.',
  })
  @ApiBody({ type: LoginDto })
  @ApiResponse({
    status: 200,
    description:
      'Login successful. Returns user data with access and refresh tokens.',
    schema: {
      example: {
        success: true,
        message: 'Login successful',
        data: {
          user: {
            id: '507f1f77bcf86cd799439011',
            username: 'johndoe',
            email: 'user@example.com',
            profileImage: 'https://example.com/profile.jpg',
          },
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          refreshToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          expiresIn: 3600,
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid email or password',
    schema: {
      example: {
        success: false,
        message: 'Invalid email or password',
      },
    },
  })
  @Post('login')
  async login(@Body(ValidationPipe) loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  /**
   * POST /auth/signup
   * Signup endpoint - returns JWT tokens
   */
  @ApiOperation({
    summary: 'User registration',
    description:
      'Create a new user account with email and password. Returns access and refresh tokens.',
  })
  @ApiBody({ type: SignupDto })
  @ApiResponse({
    status: 201,
    description: 'Registration initiated. Verification code sent to email.',
    schema: {
      example: {
        success: true,
        message: 'Verification code has been sent to your email',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error or email already registered',
    schema: {
      example: {
        success: false,
        message: 'Email already registered',
      },
    },
  })
  @Post('signup')
  async signup(@Body(ValidationPipe) signupDto: SignupDto) {
    return this.authService.signup(signupDto);
  }

  /**
   * POST /auth/verify-email
   * Verify email and create account
   */
  @ApiOperation({
    summary: 'Verify email and create account',
    description: 'Verify 6-digit code sent to email to finalize registration.',
  })
  @ApiBody({ type: VerifyEmailDto })
  @ApiResponse({
    status: 201,
    description: 'Email verified and account created successfully.',
    schema: {
      example: {
        success: true,
        message: 'Email verified and account created successfully',
        data: {
          user: {
            id: '507f1f77bcf86cd799439011',
            username: 'johndoe',
            email: 'user@example.com',
            profileImage: 'https://example.com/profile.jpg',
          },
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          refreshToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          expiresIn: 3600,
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid or expired verification code',
  })
  @Post('verify-email')
  async verifyEmail(@Body(ValidationPipe) verifyEmailDto: VerifyEmailDto) {
    return this.authService.verifyEmail(verifyEmailDto);
  }

  /**
   * POST /auth/resend-otp
   * Resend verification code
   */
  @ApiOperation({
    summary: 'Resend verification code',
    description: 'Resend a new 6-digit verification code to the user email.',
  })
  @ApiBody({ type: ResendOtpDto })
  @ApiResponse({
    status: 200,
    description: 'New verification code sent successfully.',
  })
  @ApiResponse({
    status: 400,
    description: 'No pending registration found or expired',
  })
  @Post('resend-otp')
  async resendOtp(@Body(ValidationPipe) resendOtpDto: ResendOtpDto) {
    return this.authService.resendOtp(resendOtpDto);
  }

  /**
   * POST /auth/refresh
   * Refresh access token
   */
  @ApiOperation({
    summary: 'Refresh access token',
    description: 'Generate a new access token using a valid refresh token.',
  })
  @ApiBody({ type: RefreshTokenDto })
  @ApiResponse({
    status: 200,
    description: 'New access token generated successfully.',
    schema: {
      example: {
        success: true,
        message: 'Token refreshed successfully',
        data: {
          accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          expiresIn: 3600,
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired refresh token',
  })
  @Post('refresh')
  async refresh(@Body(ValidationPipe) refreshTokenDto: RefreshTokenDto) {
    return this.authService.refreshToken(refreshTokenDto);
  }

  /**
   * POST /auth/forgot-password
   * Forgot password endpoint
   */
  @ApiOperation({
    summary: 'Request password reset',
    description:
      'Sends a 6-digit password reset code (OTP) to the provided email address.',
  })
  @ApiBody({ type: ForgotPasswordDto })
  @ApiResponse({
    status: 200,
    description: 'Password reset code sent successfully',
    schema: {
      example: {
        success: true,
        message: 'Password reset code has been sent to your email',
      },
    },
  })
  @Post('forgot-password')
  async forgotPassword(
    @Body(ValidationPipe) forgotPasswordDto: ForgotPasswordDto,
  ) {
    return this.authService.forgotPassword(forgotPasswordDto);
  }

  /**
   * POST /auth/verify-reset-otp
   * Verify the password reset OTP and return a reset token
   */
  @ApiOperation({
    summary: 'Verify password reset code',
    description:
      'Validates the 6-digit OTP sent by forgot-password and returns a short-lived reset token for resetting the password.',
  })
  @ApiBody({ type: VerifyResetOtpDto })
  @ApiResponse({
    status: 200,
    description: 'Verification code accepted. Returns a reset token.',
    schema: {
      example: {
        success: true,
        message: 'Verification code accepted',
        data: {
          resetToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          expiresIn: 600,
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid or expired verification code',
  })
  @Post('verify-reset-otp')
  async verifyResetOtp(
    @Body(ValidationPipe) verifyResetOtpDto: VerifyResetOtpDto,
  ) {
    return this.authService.verifyResetOtp(verifyResetOtpDto);
  }

  /**
   * POST /auth/reset-password
   * Set a new password using the reset token
   */
  @ApiOperation({
    summary: 'Reset password',
    description:
      'Sets a new password using the reset token returned by verify-reset-otp.',
  })
  @ApiBody({ type: ResetPasswordDto })
  @ApiResponse({
    status: 200,
    description: 'Password reset successfully',
    schema: {
      example: {
        success: true,
        message: 'Password has been reset successfully',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Passwords do not match or reset token is invalid/expired',
  })
  @Post('reset-password')
  async resetPassword(
    @Body(ValidationPipe) resetPasswordDto: ResetPasswordDto,
  ) {
    return this.authService.resetPassword(resetPasswordDto);
  }

  /**
   * GET /auth/me
   * Get current user (protected route)
   */
  @ApiOperation({
    summary: 'Get current user data',
    description:
      'Retrieve authenticated user information. Requires valid JWT token.',
  })
  @ApiBearerAuth('access-token')
  @ApiResponse({
    status: 200,
    description: 'Current user data retrieved successfully',
    schema: {
      example: {
        success: true,
        data: {
          id: '507f1f77bcf86cd799439011',
          username: 'johndoe',
          email: 'user@example.com',
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - Invalid or missing token',
  })
  @UseGuards(JwtGuard)
  @Get('me')
  async getMe(@Request() req) {
    return this.authService.getMe(req.user.userId);
  }

  /**
   * PATCH /auth/profile
   * Edit user profile (protected route)
   */
  @ApiOperation({
    summary: 'Edit user profile',
    description:
      'Update username and/or email. Requires valid JWT token. Username and email must be unique.',
  })
  @ApiBearerAuth('access-token')
  @ApiBody({ type: EditProfileDto })
  @ApiResponse({
    status: 200,
    description: 'Profile updated successfully',
    schema: {
      example: {
        success: true,
        message: 'Profile updated successfully',
        data: {
          user: {
            id: '507f1f77bcf86cd799439011',
            username: 'johndoe',
            email: 'user@example.com',
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Username or email already taken',
    schema: {
      example: {
        success: false,
        message: 'Username already taken',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - Invalid or missing token',
  })
  @UseGuards(JwtGuard)
  @Patch('profile')
  @UseInterceptors(
    FileInterceptor('profileImage', {
      storage: memoryStorage(),
      limits: {
        fileSize: 5 * 1024 * 1024, // 5MB limit
      },
      fileFilter: (req, file, cb) => {
        const allowedExts = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
        const orig = file.originalname || '';
        const ext = (orig.split('.').pop() || '').toLowerCase();
        const isImageMime =
          typeof file.mimetype === 'string' &&
          file.mimetype.startsWith('image/');
        if (!isImageMime || !allowedExts.includes(ext)) {
          console.log(
            `DEBUG: rejected upload - name='${orig}' ext='${ext}' mimetype='${file.mimetype}'`,
          );
          return cb(
            new BadRequestException('Only image files are allowed!'),
            false,
          );
        }
        cb(null, true);
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  async editProfile(
    @Request() req,
    @Body(ValidationPipe) editProfileDto: EditProfileDto,
    @UploadedFile() profileImage?: any,
  ) {
    console.log('DEBUG: editProfile called for user:', req.user.userId);
    console.log('DEBUG: profileImage present:', !!profileImage);
    let imageUrl: string | undefined = undefined;

    if (profileImage) {
      try {
        const uploadsDir = join(process.cwd(), 'uploads', 'profiles');
        fs.mkdirSync(uploadsDir, { recursive: true });
        const fileExt = extname(profileImage.originalname) || '';
        const fileName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${fileExt}`;
        const savedPath = join(uploadsDir, fileName);
        fs.writeFileSync(savedPath, profileImage.buffer);
        imageUrl = `/uploads/profiles/${fileName}`;
      } catch (error) {
        throw new BadRequestException(
          `Failed to save profile image: ${error.message}`,
        );
      }
    }

    return this.authService.editProfile(req.user.userId, {
      ...editProfileDto,
      profileImage: imageUrl,
    });
  }

  /**
   * POST /auth/change-password
   * Change user password (protected route)
   */
  @ApiOperation({
    summary: 'Change user password',
    description:
      'Update user password with verification of current password. Requires valid JWT token.',
  })
  @ApiBearerAuth('access-token')
  @ApiBody({ type: ChangePasswordDto })
  @ApiResponse({
    status: 200,
    description: 'Password changed successfully',
    schema: {
      example: {
        success: true,
        message: 'Password changed successfully',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid current password or validation error',
    schema: {
      example: {
        success: false,
        message: 'Current password is incorrect',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - Invalid or missing token',
  })
  @UseGuards(JwtGuard)
  @Post('change-password')
  async changePassword(
    @Request() req,
    @Body(ValidationPipe) changePasswordDto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(req.user.userId, changePasswordDto);
  }

  /**
   * DELETE /auth/account
   * Delete user account - soft delete (protected route)
   */
  @ApiOperation({
    summary: 'Delete user account (soft delete)',
    description:
      'Deactivate user account with password verification. Account data is retained but marked as inactive. Requires valid JWT token.',
  })
  @ApiBearerAuth('access-token')
  @ApiBody({ type: DeleteAccountDto })
  @ApiResponse({
    status: 200,
    description: 'Account deleted successfully',
    schema: {
      example: {
        success: true,
        message:
          'Your account has been successfully deleted. You can contact support to restore it.',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - Invalid password or missing token',
    schema: {
      example: {
        success: false,
        message: 'Password is incorrect. Account deletion cancelled.',
      },
    },
  })
  @UseGuards(JwtGuard)
  @Delete('account')
  async deleteAccount(
    @Request() req,
    @Body(ValidationPipe) deleteAccountDto: DeleteAccountDto,
  ) {
    return this.authService.deleteAccount(req.user.userId, deleteAccountDto);
  }
}
