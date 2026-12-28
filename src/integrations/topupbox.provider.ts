import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import {
  BuyAirtimePayload,
  BuyBulkAirtimePayload,
  BuyBulkAirtimeResult,
  BuyBulkAirtimeResultItem,
  BuyCableTvPayload,
  BuyDataPayload,
  BuyEducationPayload,
  BuyElectricityPayload,
  GetEducationPricePayload,
  UtilityProvider,
  VerifyCableTvPayload,
  VerifyElectricityPayload,
} from './utility-provider.interface';
import {
  logProviderError,
  logProviderRequest,
  logProviderResponse,
} from './provider-log.util';
import {
  getPurchaseStatus,
  isTopupBoxSuccess,
  toTopupboxCatalogResponse,
} from './vtugate-response.util';

const PROVIDER = 'TOPUPBOX' as const;

@Injectable()
export class TopupBoxProvider implements UtilityProvider {
  private baseUrl = 'https://api.topupbox.com/services/api/v2';
  private apiKey: string;

  constructor(private config: ConfigService) {
    this.apiKey = this.config.get<string>('TOPUPBOX_TOKEN') ?? '';
  }

  private ensureConfigured() {
    if (!this.apiKey) {
      throw new HttpException(
        'TOPUPBOX_TOKEN is not defined in environment variables',
        500,
      );
    }
  }

  private get headers() {
    return {
      Authorization: this.apiKey,
      'Content-Type': 'application/json',
    };
  }

  private async httpGet(action: string, url: string) {
    this.ensureConfigured();
    console.log(`[TOPUPBOX] ${action} → GET ${url}`);
    logProviderRequest(PROVIDER, action, { httpMethod: 'GET', url });
    try {
      const res = await axios.get(url, { headers: this.headers });
      console.log(
        `[TOPUPBOX] ${action} ← HTTP ${res.status} response:`,
        res.data,
      );
      logProviderResponse(PROVIDER, action, isTopupBoxSuccess(res.data), {
        httpStatus: res.status,
        body: res.data,
      });
      return res.data;
    } catch (e: unknown) {
      const err = e as {
        response?: { status?: number; data?: unknown };
        message?: string;
      };
      console.log(
        `[TOPUPBOX] ${action} ← ERROR HTTP ${err?.response?.status ?? 'n/a'}:`,
        err?.response?.data ?? err?.message ?? e,
      );
      logProviderError(PROVIDER, action, e);
      logProviderResponse(PROVIDER, action, false, {
        httpStatus: err?.response?.status,
        body: err?.response?.data ?? err?.message,
      });
      throw e;
    }
  }

  private async httpPost(action: string, url: string, body: unknown) {
    this.ensureConfigured();
    console.log(`[TOPUPBOX] ${action} → POST ${url}`);
    console.log(`[TOPUPBOX] ${action} request body:`, body);
    logProviderRequest(PROVIDER, action, { httpMethod: 'POST', url, body });
    try {
      const res = await axios.post(url, body, { headers: this.headers });
      console.log(
        `[TOPUPBOX] ${action} ← HTTP ${res.status} response:`,
        res.data,
      );
      logProviderResponse(PROVIDER, action, isTopupBoxSuccess(res.data), {
        httpStatus: res.status,
        body: res.data,
      });
      return res.data;
    } catch (e: unknown) {
      const err = e as {
        response?: { status?: number; data?: unknown };
        message?: string;
      };
      console.log(
        `[TOPUPBOX] ${action} ← ERROR HTTP ${err?.response?.status ?? 'n/a'}:`,
        err?.response?.data ?? err?.message ?? e,
      );
      logProviderError(PROVIDER, action, e);
      logProviderResponse(PROVIDER, action, false, {
        httpStatus: err?.response?.status,
        body: err?.response?.data ?? err?.message,
      });
      throw e;
    }
  }

  private toHttpException(e: unknown, fallback: string): HttpException {
    const err = e as {
      response?: {
        status?: number;
        data?: { message?: string; description?: string };
      };
      message?: string;
    };
    const message =
      err?.response?.data?.message ??
      err?.response?.data?.description ??
      err?.message ??
      fallback;
    return new HttpException(message, err?.response?.status || 500);
  }

  async getAirtimeServices() {
    console.log('[TOPUPBOX] getAirtimeServices start');
    const data = ['mtn', 'airtel', 'glo', '9mobile'].map((provider) => ({
      provider,
      name: provider,
    }));

    const result = {
      status: '200',
      description: 'Airtime providers',
      data,
    };
    console.log('[TOPUPBOX] getAirtimeServices response:', result);
    return result;
  }

  async buyAirtime(payload: BuyAirtimePayload) {
    console.log('[TOPUPBOX] buyAirtime start', payload);
    const result = await this.recharge(payload.provider, 'airtime', {
      amount: payload.amount,
      beneficiary: payload.phone_number,
      customer_reference: payload.customer_reference,
    });
    console.log('[TOPUPBOX] buyAirtime response:', result);
    return result;
  }

  /** TopupBox has no bulk endpoint — buy each number sequentially. */
  async buyBulkAirtime(
    payload: BuyBulkAirtimePayload,
  ): Promise<BuyBulkAirtimeResult> {
    console.log('[TOPUPBOX] buyBulkAirtime start (sequential)', {
      count: payload.phone_numbers?.length,
      amount: payload.amount,
    });

    const results: BuyBulkAirtimeResultItem[] = [];

    for (const phone of payload.phone_numbers ?? []) {
      try {
        const result = await this.buyAirtime({
          provider: payload.provider,
          phone_number: phone,
          amount: payload.amount,
          customer_reference: payload.customer_reference,
        });
        const status = getPurchaseStatus(result);
        const ok = status === '2000' || isTopupBoxSuccess(result);
        const pending = status === '3000';
        results.push({
          phone,
          status: ok ? 'success' : pending ? 'pending' : 'failed',
          amount: Number(payload.amount) || 0,
          message:
            result && typeof result === 'object'
              ? String(result.message ?? result.description ?? '') || undefined
              : undefined,
        });
      } catch (e: unknown) {
        results.push({
          phone,
          status: 'failed',
          amount: Number(payload.amount) || 0,
          message: e instanceof Error ? e.message : 'Airtime purchase failed',
        });
      }
    }

    const totalSuccessful = results.filter(
      (r) => r.status === 'success',
    ).length;
    const totalFailed = results.filter((r) => r.status === 'failed').length;
    const pending = results.filter((r) => r.status === 'pending').length;
    const successfulAmount = results
      .filter((r) => r.status === 'success')
      .reduce((sum, r) => sum + r.amount, 0);
    const failedAmount = results
      .filter((r) => r.status === 'failed')
      .reduce((sum, r) => sum + r.amount, 0);

    let status = 'FAILED';
    if (pending > 0 && totalSuccessful === 0) {
      status = '3000';
    } else if (totalSuccessful > 0) {
      status = '2000';
    }

    return {
      status,
      message: `Bulk airtime processed: ${totalSuccessful} successful, ${totalFailed} failed`,
      total_requested: results.length,
      total_successful: totalSuccessful,
      total_failed: totalFailed,
      successful_amount: successfulAmount,
      failed_amount: failedAmount,
      results,
    };
  }

  async getDataServices() {
    console.log('[TOPUPBOX] getDataServices start');
    const data = ['mtn', 'airtel', 'glo', '9mobile'].map((provider) => ({
      provider,
      name: provider,
    }));

    const result = {
      status: '200',
      description: 'Data networks',
      data,
    };
    console.log('[TOPUPBOX] getDataServices response:', result);
    return result;
  }

  async getDataTypes(_network: string) {
    console.log('[TOPUPBOX] getDataTypes start', { network: _network });
    const result = {
      status: '200',
      requiresDataTypeSelection: false,
      description: 'TopupBox data plans',
      data: [],
    };
    console.log('[TOPUPBOX] getDataTypes response:', result);
    return result;
  }

  async getDataPlans(network: string) {
    console.log('[TOPUPBOX] getDataPlans start', { network });
    const result = await this.httpGet(
      'getDataPlans',
      `${this.baseUrl}/w1/data-price-point/${network}`,
    );
    console.log('[TOPUPBOX] getDataPlans response:', result);
    return result;
  }

  async buyData(payload: BuyDataPayload) {
    console.log('[TOPUPBOX] buyData start', payload);
    const result = await this.recharge(payload.provider, 'data', {
      amount: payload.amount,
      beneficiary: payload.phone_number,
      customer_reference: payload.customer_reference,
      tariffTypeId: payload.plan_code,
    });
    console.log('[TOPUPBOX] buyData response:', result);
    return result;
  }

  async getElectricityServices() {
    console.log('[TOPUPBOX] getElectricityServices start');
    const result = await this.httpGet(
      'getElectricityServices',
      'https://sandbox.vasapi.topupbox.com/services/bills/all-billers',
    );
    console.log('[TOPUPBOX] getElectricityServices response:', result);
    return result;
  }

  async verifyElectricity(payload: VerifyElectricityPayload) {
    console.log('[TOPUPBOX] verifyElectricity start', payload);
    const result = await this.validateMeter(payload.disco, payload.meter_no);
    console.log('[TOPUPBOX] meter validate response:', result);
    return result;
  }

  async buyElectricity(payload: BuyElectricityPayload) {
    console.log('[TOPUPBOX] buyElectricity start', payload);
    try {
      const url =
        'https://sandbox.vasapi.topupbox.com/services/bills/electricity-request';

      const body = {
        service_type: payload.disco,
        account_number: payload.meter_no,
        amount: payload.amount,
        metadata: payload.customer_reference || '',
        phone: payload.phone_number,
        agentId: process.env.TOPUPBOX_AGENT_ID,
        secret: process.env.TOPUPBOX_SECRET,
      };

      const result = await this.httpPost('buyElectricity', url, body);
      console.log('[TOPUPBOX] buyElectricity response:', result);
      return result;
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Electricity payment failed');
    }
  }

  async getCableProviders() {
    // TopupBox uses provider slugs as identifiers (no numeric service_id catalog).
    return toTopupboxCatalogResponse(
      [
        {
          service_id: 'dstv',
          serviceId: 'dstv',
          tv_name: 'dstv',
          name: 'dstv',
          network_name: 'dstv',
          provider: 'topupbox',
        },
        {
          service_id: 'gotv',
          serviceId: 'gotv',
          tv_name: 'gotv',
          name: 'gotv',
          network_name: 'gotv',
          provider: 'topupbox',
        },
        {
          service_id: 'startimes',
          serviceId: 'startimes',
          tv_name: 'startimes',
          name: 'startimes',
          network_name: 'startimes',
          provider: 'topupbox',
        },
      ],
      'Cable TV providers',
    );
  }

  async getCableServices(serviceType: string) {
    console.log('[TOPUPBOX] getCableServices start', { serviceType });
    const result = await this.getCableBillers(serviceType);
    console.log('[TOPUPBOX] getCableServices response:', result);
    return result;
  }

  async getCablePlans(provider: string) {
    console.log('[TOPUPBOX] getCablePlans start', { provider });
    const result = await this.httpGet(
      'getCablePlans',
      `https://sandbox.vasapi.topupbox.com/services/bills/w1/cable/plans/${provider}`,
    );
    console.log('[TOPUPBOX] getCablePlans response:', result);
    return result;
  }

  async verifyCableTv(payload: VerifyCableTvPayload) {
    console.log('[TOPUPBOX] verifyCableTv start', payload);
    const provider = payload.provider ?? '';
    const result = await this.validateCable(provider, payload.smartcard_number);
    console.log('[TOPUPBOX] cable validate response:', result);
    return result;
  }

  async buyCableTv(payload: BuyCableTvPayload) {
    console.log('[TOPUPBOX] buyCableTv start', payload);
    try {
      const url =
        'https://sandbox.vasapi.topupbox.com/services/bills/cable-request';

      const body = {
        smartcard_number: payload.smartcard_number,
        total_amount: payload.amount,
        product_code: payload.plan_code,
        addon_code: [],
        product_monthsPaidFor: 1,
        service_type: payload.provider,
        agentId: process.env.TOPUPBOX_AGENT_ID,
        secret: process.env.TOPUPBOX_SECRET,
      };

      const result = await this.httpPost('buyCableTv', url, body);
      console.log('[TOPUPBOX] buyCableTv response:', result);
      return result;
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Cable payment failed');
    }
  }

  /**
   * TopupBox MTN expects local format with leading 0 (0706…),
   * not without it (7060…). Other networks get standard NG local format.
   */
  private formatPhoneForTopupBox(provider: string, phone: string): string {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (!digits) {
      return '';
    }

    let local = digits;

    if (local.startsWith('234') && local.length >= 12) {
      local = `0${local.slice(3, 13)}`;
    } else if (local.length === 10) {
      local = `0${local}`;
    } else if (local.length === 11 && !local.startsWith('0')) {
      local = `0${local.slice(-10)}`;
    } else if (local.length > 11 && local.startsWith('0')) {
      local = local.slice(0, 11);
    }

    const isMtn = provider.toLowerCase().includes('mtn');
    if (isMtn) {
      // 7060… → 07060… (MTN must start with 0)
      if (local.startsWith('70') && !local.startsWith('0')) {
        local = `0${local}`.slice(0, 11);
      }
      if (!local.startsWith('0') && local.startsWith('7')) {
        local = `0${local}`.slice(0, 11);
      }
      console.log('[TOPUPBOX] MTN phone normalized', {
        input: phone,
        output: local,
      });
    }

    return local;
  }

  private async recharge(
    provider: string,
    type: 'airtime' | 'data',
    payload: {
      amount: number;
      beneficiary: string;
      customer_reference?: string;
      tariffTypeId?: string;
    },
  ) {
    const beneficiary = this.formatPhoneForTopupBox(
      provider,
      payload.beneficiary,
    );
    console.log('[TOPUPBOX] recharge start', {
      provider,
      type,
      payload: { ...payload, beneficiary },
    });
    try {
      const url = `${this.baseUrl}/w1/recharge/${provider.toLowerCase()}/${type}`;
      const finalPayload = {
        amount: payload.amount,
        beneficiary,
        customer_reference: payload.customer_reference,
        tariffTypeId: payload.tariffTypeId,
      };

      const result = await this.httpPost(`recharge/${type}`, url, finalPayload);
      console.log('[TOPUPBOX] recharge response:', result);
      return result;
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Recharge failed');
    }
  }

  private async validateMeter(serviceType: string, meterNumber: string) {
    console.log('[TOPUPBOX] validateMeter start', { serviceType, meterNumber });
    try {
      const url =
        'https://sandbox.vasapi.topupbox.com/services/bills/verify-name-elec';

      return await this.httpPost('verifyElectricity', url, {
        service_type: serviceType,
        account_number: meterNumber,
      });
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Meter validation failed');
    }
  }

  private async getCableBillers(serviceType: string) {
    console.log('[TOPUPBOX] getCableBillers start', { serviceType });
    try {
      const url =
        'https://sandbox.vasapi.topupbox.com/services/bills/multichoice-list';

      return await this.httpPost('getCableServices', url, {
        service_type: serviceType,
      });
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Failed to fetch cable billers');
    }
  }

  private async validateCable(provider: string, smartcard: string) {
    console.log('[TOPUPBOX] validateCable start', { provider, smartcard });
    try {
      const url =
        'https://sandbox.vasapi.topupbox.com/services/bills/verify-name-elec';

      return await this.httpPost('verifyCableTv', url, {
        service_type: provider,
        account_number: smartcard,
      });
    } catch (e: unknown) {
      throw this.toHttpException(e, 'Cable validation failed');
    }
  }

  async getEducationServices() {
    console.log('[TOPUPBOX] getEducationServices — not supported');
    throw new HttpException(
      'Education pins are only available when VTUGate is the active provider',
      501,
    );
  }

  async getEducationPrice(_payload: GetEducationPricePayload) {
    console.log('[TOPUPBOX] getEducationPrice — not supported', _payload);
    throw new HttpException(
      'Education pins are only available when VTUGate is the active provider',
      501,
    );
  }

  async buyEducation(_payload: BuyEducationPayload) {
    console.log('[TOPUPBOX] buyEducation — not supported', _payload);
    throw new HttpException(
      'Education pins are only available when VTUGate is the active provider',
      501,
    );
  }
}
