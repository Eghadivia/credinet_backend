import {
  Controller,
  forwardRef,
  Headers,
  Inject,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { pickString } from 'src/integrations/vtugate-response.util';
import { WalletService } from './wallet.service';

@ApiTags('Payments')
@Controller('payments')
export class VtuGateWebhookController {
  constructor(
    private wallet: WalletService,
    @Inject(forwardRef(() => FulfillmentService))
    private fulfillment: FulfillmentService,
  ) {}

  @Post('vtugate-webhook')
  @ApiOperation({
    summary: 'VTUGate inbound webhook (customer.wallet.funded)',
  })
  async handle(
    @Req() req: any,
    @Headers('x-vtugate-signature') signature: string,
  ) {
    const rawBody = req.body;
    let raw = '';
    if (Buffer.isBuffer(rawBody)) {
      raw = rawBody.toString('utf8');
    } else if (typeof rawBody === 'string') {
      raw = rawBody;
    } else if (rawBody && typeof rawBody === 'object') {
      raw = JSON.stringify(rawBody);
    }

    const headerSig =
      signature ||
      req.headers?.['x-vtugate-signature'] ||
      req.headers?.['X-VTUGate-Signature'];

    if (!this.wallet.verifyWebhookSignature(raw, headerSig)) {
      console.error('[VTUGATE][WEBHOOK] invalid HMAC signature');
      throw new UnauthorizedException('Invalid VTUGate signature');
    }

    let event: any;
    try {
      event = JSON.parse(raw);
    } catch {
      console.error('[VTUGATE][WEBHOOK] JSON parse failed');
      return { received: true };
    }

    const eventName = String(event?.event ?? '').toLowerCase();
    const data = (event?.data ?? event) as Record<string, unknown>;
    const purchaseRef = pickString(data, [
      'external_reference',
      'externalReference',
    ]);
    const providerTransactionId = pickString(data, [
      'transaction_id',
      'transactionId',
    ]);
    if (
      eventName !== 'customer.wallet.funded' &&
      eventName !== 'customer.wallet.created' &&
      (purchaseRef?.startsWith('tx_') || providerTransactionId)
    ) {
      await this.fulfillment.applyProviderWebhook({
        externalReference: purchaseRef || undefined,
        transactionId: providerTransactionId || undefined,
        payload: data,
      });
      return { received: true };
    }

    // Funding-only guard. Purchase events are routed above and never reach it.
    if (eventName === 'customer.wallet.funded') {
      const funding = await this.wallet.fundingState();
      if (!funding.enabled) {
        // 503 so VTUGate retries; nothing is recorded or credited here.
        console.error(
          `[VTUGATE][WEBHOOK] funding refused: funding disabled on this server (env=${funding.environment ?? 'unset'})`,
        );
        throw new ServiceUnavailableException(
          'Funding is disabled on this server',
        );
      }
    }

    return this.wallet.handleIncomingWebhook(event);
  }
}
