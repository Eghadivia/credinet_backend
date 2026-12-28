import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsString, Max, Min } from 'class-validator';
import { ServiceType } from '@prisma/client';

export class UpdatePricingMarkupDto {
  @ApiProperty({
    enum: ServiceType,
    example: 'AIRTIME',
  })
  @IsEnum(ServiceType)
  serviceType!: ServiceType;

  @ApiProperty({
    example: 'mtn',
    description:
      'Provider slug from the live VTU catalog (e.g. mtn, ekedc, nabteb).',
  })
  @IsString()
  provider!: string;

  @ApiProperty({
    example: 2,
    minimum: 0,
    maximum: 500,
  })
  @IsNumber()
  @Min(0)
  @Max(500)
  markupPercent!: number;
}
