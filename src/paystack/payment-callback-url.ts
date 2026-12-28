import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

/** Browser origin + /payment-success so Flutterwave returns to the same host. */
export class PaymentCallbackUrlMixin {
  @ApiPropertyOptional({
    example: 'https://www.credinet.net/payment-success',
    description: 'Frontend origin payment-success URL',
  })
  @IsOptional()
  @IsString()
  callbackUrl?: string;
}
