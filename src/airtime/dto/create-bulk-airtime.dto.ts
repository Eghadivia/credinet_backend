import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class CreateBulkAirtimeDto extends PaymentCallbackUrlMixin {
  @ApiProperty({ example: 'mtn', description: 'Network provider id' })
  @IsString()
  provider!: string;

  @ApiProperty({
    example: ['8023456789', '8034567890'],
    description: 'Recipient phones (without +234). Max 50. Same amount each.',
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  phones!: string[];

  @ApiProperty({
    example: 500,
    minimum: 50,
    description: 'Airtime amount per phone (NGN)',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(50)
  amount!: number;

  @ApiPropertyOptional({ example: 'plan_01' })
  @IsOptional()
  @IsString()
  planId?: string;
}
