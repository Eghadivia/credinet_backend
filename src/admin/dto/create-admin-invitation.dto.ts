import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { INVITABLE_ADMIN_ROLES } from '../admin-roles';

export class CreateAdminInvitationDto {
  @ApiProperty({ example: 'John' })
  @IsString()
  @MinLength(1)
  firstName!: string;

  @ApiProperty({ example: 'Doe' })
  @IsString()
  @MinLength(1)
  lastName!: string;

  @ApiProperty({ example: 'john@example.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({
    enum: INVITABLE_ADMIN_ROLES,
    example: UserRole.CREDINET_ADMIN,
  })
  @IsIn(INVITABLE_ADMIN_ROLES)
  role!: (typeof INVITABLE_ADMIN_ROLES)[number];

  @ApiPropertyOptional({ example: 48, default: 48, minimum: 1, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  expiresInHours?: number;
}
