import { IsNotEmpty, IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ResetPasswordDto {
  @ApiProperty({
    description: 'Short-lived reset token returned by the verify OTP endpoint',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  @IsString()
  @IsNotEmpty({ message: 'Reset token is required' })
  resetToken: string;

  @ApiProperty({
    description: 'New password (minimum 6 characters)',
    example: 'NewPassword123',
    minLength: 6,
  })
  @IsString()
  @IsNotEmpty({ message: 'New password is required' })
  @MinLength(6, { message: 'New password must be at least 6 characters' })
  newPassword: string;

  @ApiProperty({
    description: 'Confirmation of the new password',
    example: 'NewPassword123',
  })
  @IsString()
  @IsNotEmpty({ message: 'Password confirmation is required' })
  confirmNewPassword: string;
}
