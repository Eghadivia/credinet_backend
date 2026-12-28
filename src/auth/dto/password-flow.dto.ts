import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Length, MinLength, Matches } from 'class-validator';

export class ForgotPasswordDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Registered email or phone number',
  })
  @IsString()
  emailOrPhone!: string;
}

export class VerifyResetOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString()
  @Length(6, 6)
  code!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({
    example: 'StrongPass1!',
    description: 'At least 12 chars with letters, numbers & symbols',
  })
  @IsString()
  @MinLength(12)
  @Matches(/[A-Za-z]/, { message: 'Password must include letters' })
  @Matches(/[0-9]/, { message: 'Password must include a number' })
  @Matches(/[^A-Za-z0-9]/, { message: 'Password must include a symbol' })
  newPassword!: string;
}

export class ResendResetOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;
}

export class ResendOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;
}
