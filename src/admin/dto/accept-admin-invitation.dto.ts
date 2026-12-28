import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

export class AcceptAdminInvitationDto {
  @ApiProperty({
    example: 'StrongPass1!',
    description: 'At least 12 characters with letters, numbers, and a symbol',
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

  @ApiPropertyOptional({
    example: '8023456789',
    description: 'Required when this email does not already have an account',
  })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiProperty({ example: true })
  @IsBoolean()
  termsAccepted!: boolean;
}
