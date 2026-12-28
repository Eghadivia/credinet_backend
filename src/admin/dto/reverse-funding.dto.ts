import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches } from 'class-validator';

export class ReverseFundingDto {
  @ApiProperty({ example: 'pp_f37fc2950feb551ad10c4f9dc59e457cb61d5249' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{4,128}$/)
  providerRef!: string;

  @ApiProperty({
    example: 'Deposit was made in the DEV environment, not LIVE',
  })
  @IsString()
  @Length(10, 500)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Refuse the reversal unless the credit belongs to this wallet',
  })
  @IsOptional()
  @IsString()
  expectedWalletId?: string;
}
