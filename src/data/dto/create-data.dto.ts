import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class CreateDataDto extends PaymentCallbackUrlMixin {
  @ApiProperty({ example: 'mtn', description: 'Network provider id' })
  @IsString()
  provider!: string;

  @ApiProperty({ example: '8023456789', description: 'Phone without +234' })
  @IsString()
  phone!: string;

  @ApiProperty({ example: '100.01', description: 'Selected data plan code/id' })
  @IsString()
  planId!: string;

  @ApiProperty({ example: 1020, minimum: 1, description: 'Customer payable amount (plan price + admin markup)' })
  @IsNumber()
  @Min(1)
  amount!: number;

  @ApiPropertyOptional({
    example: '246',
    description: 'VTUGate service_id when data type selection is required',
  })
  @IsOptional()
  @IsString()
  serviceId?: string;
}
