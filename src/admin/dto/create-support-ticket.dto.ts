import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';

export class CreateSupportTicketDto {
  @ApiProperty({ example: 'clxxxxxxxx' })
  @IsString()
  userId!: string;

  @ApiProperty({ example: 'Payment not reflected' })
  @IsString()
  @MinLength(3)
  subject!: string;

  @ApiProperty({ example: 'I paid for airtime but it was not delivered.' })
  @IsString()
  @MinLength(1)
  body!: string;
}
