import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({ example: 'Jane' })
  @IsString()
  firstName!: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  lastName!: string;

  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: '8023456789' })
  @IsString()
  phone!: string;

  @ApiProperty({
    example: 'StrongPass1!',
    description: 'At least 12 chars with letters, numbers & symbols',
  })
  @IsString()
  @MinLength(12, { message: 'Password must be at least 12 characters' })
  @Matches(/[A-Za-z]/, { message: 'Password must include letters' })
  @Matches(/[0-9]/, { message: 'Password must include a number' })
  @Matches(/[^A-Za-z0-9]/, {
    message: 'Password must include a symbol',
  })
  password!: string;

  @ApiProperty({ example: 'StrongPass1!' })
  @IsString()
  confirmPassword!: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  termsAccepted!: boolean;
}
