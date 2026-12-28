import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class CreateAirtimeDto extends PaymentCallbackUrlMixin {
  @ApiProperty({ example: 'mtn', description: 'Network provider id' })
  @IsString()
  provider!: string;

  @ApiProperty({ example: '8023456789', description: 'Phone without +234' })
  @IsString()
  phone!: string;

  @ApiProperty({ example: 500, minimum: 1 })
  @IsNumber()
  @Min(1)
  amount!: number;

  @ApiPropertyOptional({ example: 'plan_01' })
  @IsOptional()
  @IsString()
  planId?: string;
}
