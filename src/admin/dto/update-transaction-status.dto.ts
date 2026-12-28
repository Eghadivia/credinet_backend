import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { TxStatus } from '@prisma/client';

export class UpdateTransactionStatusDto {
  @ApiProperty({ enum: TxStatus, example: 'SUCCESS' })
  @IsEnum(TxStatus)
  status!: TxStatus;
}
