import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { UtilityProviderType } from '@prisma/client';

export class UpdateProviderSettingsDto {
  @ApiProperty({ enum: UtilityProviderType, example: 'TOPUPBOX' })
  @IsEnum(UtilityProviderType)
  provider!: UtilityProviderType;
}
