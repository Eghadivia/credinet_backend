import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';

export class WalletKycDto {
  @ApiProperty({ example: '22112345678', description: '11-digit BVN' })
  @IsString()
  @Matches(/^\d{11}$/, { message: 'BVN must be 11 digits' })
  bvn!: string;

  @ApiPropertyOptional({ example: 'Chidi' })
  @IsOptional()
  @IsString()
  middleName?: string;

  @ApiPropertyOptional({
    example: '08012345678',
    description: 'Nigerian mobile in 0XXXXXXXXXX form (required by VTUGate)',
  })
  @IsOptional()
  @IsString()
  phone?: string;
}
