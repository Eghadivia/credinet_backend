import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { isVtuGateSuccess } from 'src/integrations/vtugate-response.util';
import { FulfillmentService } from 'src/payments/fulfillment.service';
import { PrismaService } from 'src/prisma/prisma.service';

const METER_PROVIDER_MISMATCH =
  'Meter number does not match the selected provider.';

const PLACEHOLDER_IDENTITY =
  /^(unknown(\s+name)?|n\/?a|none|null|not\s+available|-+|—+|customer)$/i;

/** VTUGate catalog/verify responses use "200"; TopupBox uses "2000". */
function isMeterValidationSuccess(validation: unknown): boolean {
  if (isVtuGateSuccess(validation)) {
    return true;
  }
  if (!validation || typeof validation !== 'object') {
    return false;
  }
  const status = (validation as { status?: unknown }).status;
  return status === '200' || status === '2000' || status === 200;
}

function pickIdentityValue(source: unknown, keys: string[]): string | null {
  if (!source || typeof source !== 'object') {
    return null;
  }
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function extractMeterIdentity(validation: unknown): {
  customerName: string | null;
  serviceAddress: string | null;
} {
  const nameKeys = [
    'customerName',
    'customer_name',
    'name',
    'meter_name',
    'accountName',
    'account_name',
  ];
  const addressKeys = [
    'serviceAddress',
    'service_address',
    'cust_address',
    'customer_address',
    'address',
    'customerAddress',
  ];

  const root = validation && typeof validation === 'object' ? validation : {};
  const data = (root as { data?: unknown }).data;
  const firstRow = Array.isArray(data) ? data[0] : data;

  const customerName =
    pickIdentityValue(firstRow, nameKeys) ?? pickIdentityValue(root, nameKeys);
  const serviceAddress =
    pickIdentityValue(firstRow, addressKeys) ??
    pickIdentityValue(root, addressKeys);

  return { customerName, serviceAddress };
}

function isUsableIdentity(value: string | null): boolean {
  if (!value) {
    return false;
  }
  return !PLACEHOLDER_IDENTITY.test(value);
}

function assertMeterMatchesProvider(validation: unknown) {
  const { customerName, serviceAddress } = extractMeterIdentity(validation);
  if (!isUsableIdentity(customerName) || !isUsableIdentity(serviceAddress)) {
    throw new BadRequestException(METER_PROVIDER_MISMATCH);
  }
}

@Injectable()
export class ElectricityService {
  constructor(
    private prisma: PrismaService,
    private providerResolver: ProviderResolverService,
    private fulfillment: FulfillmentService,
  ) {}

  async validateMeter(dto: { serviceType: string; meterNumber: string }) {
    const utilityProvider = await this.providerResolver.getProvider();
    const validation = await utilityProvider.verifyElectricity({
      disco: dto.serviceType,
      meter_no: dto.meterNumber,
    });

    if (!isMeterValidationSuccess(validation)) {
      const description =
        validation &&
        typeof validation === 'object' &&
        'description' in validation
          ? String((validation as { description: unknown }).description)
          : undefined;
      throw new BadRequestException(description || 'Invalid meter details');
    }

    assertMeterMatchesProvider(validation);
    return validation;
  }

  async create(dto: any, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // VTUGate and utility providers require a minimum electricity purchase of ₦1,000
    if (Number(dto?.amount) < 1000) {
      throw new BadRequestException(
        'Minimum electricity payment amount is ₦1,000',
      );
    }

    // Re-validate meter before payment (including provider/name match)
    const validation = await this.validateMeter({
      serviceType: dto.serviceType,
      meterNumber: dto.meterNumber,
    });
    const { customerName, serviceAddress } = extractMeterIdentity(validation);

    // ✅ Create transaction
    const tx = await this.prisma.transaction.create({
      data: {
        userId,
        type: 'ELECTRICITY',
        provider: dto.serviceType,
        meterNumber: dto.meterNumber,
        phone: dto.phone || user.phone,
        amount: dto.amount,
        reference: `tx_${Date.now()}`,
        status: 'PENDING',
        paymentStatus: 'PENDING',
        serviceAddress: serviceAddress || undefined,
        meterCustomerName: customerName || undefined,
      } as any,
    });

    try {
      await this.fulfillment.debitWalletForTransaction(tx);
      const paid = await this.prisma.transaction.findUnique({
        where: { id: tx.id },
      });
      await this.fulfillment.processTransactionFulfillment(paid);
    } catch (error: any) {
      if (error?.getStatus?.() === 400) {
        throw error;
      }
      throw error;
    }

    const updated = await this.prisma.transaction.findUnique({
      where: { id: tx.id },
    });

    return {
      message: 'Purchase submitted',
      reference: tx.reference,
      status: updated?.status,
      ...(updated?.units ? { units: updated.units } : {}),
      ...((updated as any)?.token ? { token: (updated as any).token } : {}),
      ...(updated?.meterCustomerName
        ? { meterCustomerName: updated.meterCustomerName }
        : {}),
      ...(updated?.serviceAddress
        ? { serviceAddress: updated.serviceAddress }
        : {}),
      ...(updated?.paymentUsedFor
        ? { paymentUsedFor: updated.paymentUsedFor }
        : {}),
      ...(updated?.debtBefore != null
        ? { debtBefore: updated.debtBefore }
        : {}),
      ...(updated?.debtRemaining != null
        ? { debtRemaining: updated.debtRemaining }
        : {}),
    };
  }
}
