import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;
export type AdminRole = 'SUPER_ADMIN' | 'ADMIN' | 'SUB_ADMIN';

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, unique: true })
  username: string;

  @Prop({ required: true, unique: true })
  email: string;

  @Prop({ required: true })
  password: string;

  @Prop({ default: false })
  termsAccepted: boolean;

  @Prop({ type: String, default: null, sparse: true })
  resetToken?: string | null;

  @Prop({ type: Date, default: null })
  resetTokenExpiry?: Date | null;

  @Prop({ type: String, default: null })
  resetOtp?: string | null;

  @Prop({ type: Date, default: null })
  resetOtpExpiry?: Date | null;

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ default: false })
  isAdmin: boolean;

  /**
   * Admin privilege level.
   * Legacy admins (isAdmin = true, adminRole = null) are treated as
   * SUPER_ADMIN so existing installations keep full access.
   */
  @Prop({
    type: String,
    enum: ['SUPER_ADMIN', 'ADMIN', 'SUB_ADMIN'],
    default: null,
  })
  adminRole?: AdminRole | null;

  @Prop({ type: String, default: null, sparse: true })
  fullName?: string | null;

  @Prop({ type: String, default: null })
  profileImage?: string | null;

  @Prop({ type: String, default: null })
  fcmToken?: string | null;

  @Prop({ type: [String], default: [] })
  fcmTokens: string[];
}

export const UserSchema = SchemaFactory.createForClass(User);

// Indexes are handled by @Prop definitions
