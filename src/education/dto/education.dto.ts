import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNumber, IsOptional, IsString, Min } from 'class-validator';

import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class CreateEducationDto extends PaymentCallbackUrlMixin {
  @ApiProperty({ example: '136' })
  @IsString()
  serviceId!: string;

  @ApiProperty({
    example: 'nabteb_pin',
    description:
      'VTUGate buyeducation product_code (e.g. nabteb_pin). Not the price API type field.',
  })
  @IsString()
  productCode!: string;

  @ApiProperty({ example: '8023450789' })
  @IsString()
  phone!: string;

  @ApiProperty({ example: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiProperty({
    example: 200,
    minimum: 50,
    description: 'Total amount (price × quantity)',
  })
  @Type(() => Number)
  @IsNumber()
  @Min(50)
  amount!: number;

  @ApiPropertyOptional({ example: 'WAEC' })
  @IsOptional()
  @IsString()
  provider?: string;
}
