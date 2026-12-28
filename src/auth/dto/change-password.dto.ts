import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MinLength } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({ example: 'OldPass1!word' })
  @IsString()
  currentPassword!: string;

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
  newPassword!: string;
}
