import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class SimulateFundingDto {
  @ApiProperty({ example: 5000, description: 'Amount in Naira' })
  @Type(() => Number)
  @IsNumber()
  @Min(50)
  @Max(50000)
  amount!: number;
}
