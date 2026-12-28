import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentCallbackUrlMixin } from 'src/paystack/payment-callback-url';

export class ValidateCableDto {
  @ApiProperty({
    example: 'dstv',
    description: 'Cable provider slug: dstv | gotv | startimes',
  })
  @IsString()
  provider!: string;

  @ApiProperty({ example: '2028632295' })
  @IsString()
  smartcardNumber!: string;

  @ApiPropertyOptional({
    example: '322',
    description: 'VTUGate service_id from GET /cable/providers',
  })
  @IsOptional()
  @IsString()
  serviceId?: string;
}

export class CreateCableDto extends PaymentCallbackUrlMixin {
  @ApiProperty({ example: 'dstv' })
  @IsString()
  provider!: string;

  @ApiProperty({ example: '2028632295' })
  @IsString()
  smartcardNumber!: string;

  @ApiProperty({
    example: 'dstv-padi',
    description: 'Selected bouquet/product code',
  })
  @IsString()
  productCode!: string;

  @ApiProperty({
    example: 4400,
    minimum: 1,
    description: 'Customer payable amount (package price + admin markup)',
  })
  @IsNumber()
  @Min(1)
  amount!: number;

  @ApiPropertyOptional({
    example: '322',
    description: 'VTUGate service_id from GET /cable/providers',
  })
  @IsOptional()
  @IsString()
  serviceId?: string;
}
