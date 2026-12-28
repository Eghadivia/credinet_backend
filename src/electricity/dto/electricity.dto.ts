import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class ValidateElectricityDto {
  @ApiProperty({
    example: 'ikeja_electric_prepaid',
    description: 'Disco service type from /electricity/billers',
  })
  @IsString()
  serviceType!: string;

  @ApiProperty({ example: '45009876543' })
  @IsString()
  meterNumber!: string;
}

export class CreateElectricityDto extends PaymentCallbackUrlMixin {
  @ApiProperty({
    example: 'ikeja_electric_prepaid',
    description: 'Disco service type from /electricity/billers',
  })
  @IsString()
  serviceType!: string;

  @ApiProperty({ example: '45009876543' })
  @IsString()
  meterNumber!: string;

  @ApiProperty({ example: 5000, minimum: 50 })
  @IsNumber()
  @Min(50)
  amount!: number;

  @ApiPropertyOptional({
    example: '8023456789',
    description: 'Optional phone; defaults to user profile phone',
  })
  @IsOptional()
  @IsString()
  phone?: string;
}
