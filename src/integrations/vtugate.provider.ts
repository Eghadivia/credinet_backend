/* eslint-disable @typescript-eslint/no-redundant-type-constituents */
/* eslint-disable @typescript-eslint/no-base-to-string */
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
  asRecordArray,
  describeVtuGateService,
  formatDataTypeLabel,
  classifyVtuGateOutcome,
  extractVtuGateRecord,
  extractElectricitySettlement,
  isVtuGateSuccess,
  providerStatusLabel,
  providerTransactionId,
  NETWORK_ALIASES,
  normalizeNigerianPhoneForVtuGate,
  normalizeProviderKey,
  pickNetworkName,
  pickNumber,
  pickString,
  providerKeysMatch,
  toTopupboxCatalogResponse,
  toTopupboxPurchaseStatus,
} from './vtugate-response.util';
import {
  logProviderError,
  logProviderRequest,
  logProviderResponse,
} from './provider-log.util';
import {
  readChargedAmount,
  readProviderCatalogPrice,
  readProviderCommission,
  vtugatePurchaseAmounts,
} from 'src/pricing/vtugate-sale-pricing';

type ServiceCacheKey = 'airtime' | 'data' | 'electricity' | 'tv' | 'education';

type ServiceCacheEntry = {
  fetchedAt: number;
  services: Record<string, unknown>[];
};

/** Keep catalogs briefly; electricity billers always force-refresh. */
const SERVICE_CACHE_TTL_MS = 60_000;

const PROVIDER = 'VTUGATE' as const;

@Injectable()
export class VtuGateProvider implements UtilityProvider {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly serviceCache = new Map<ServiceCacheKey, ServiceCacheEntry>();

  constructor(private config: ConfigService) {
    const baseUrl =
      this.config.get<string>('VTUGATE_BASE_URL') ?? 'https://api.vtugate.com';
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = this.config.get<string>('VTUGATE_API_KEY') ?? '';
  }

  private ensureConfigured() {
    if (!this.apiKey) {
      throw new HttpException(
        'VTUGATE_API_KEY is not defined in environment variables',
        500,
      );
    }
  }

  private get headers() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    };
  }

  private async post(
    action: string,
    path: string,
    body: Record<string, string | number>,
    timeoutMs?: number,
  ) {
    this.ensureConfigured();
    const url = `${this.baseUrl}${path}`;
    logProviderRequest(PROVIDER, action, { httpMethod: 'POST', url, body });
    try {
      const res = await axios.post(
        url,
        new URLSearchParams(
          Object.entries(body).reduce<Record<string, string>>((acc, [k, v]) => {
            acc[k] = String(v);
            return acc;
          }, {}),
        ),
        {
          headers: this.headers,
          ...(timeoutMs ? { timeout: timeoutMs } : {}),
        },
      );
      logProviderResponse(PROVIDER, action, isVtuGateSuccess(res.data), {
        httpStatus: res.status,
        body: res.data,
      });
      return res.data;
    } catch (e: any) {
      logProviderError(PROVIDER, action, e);
      logProviderResponse(PROVIDER, action, false, {
        httpStatus: e?.response?.status,
        body: e?.response?.data ?? e?.message,
      });
      throw new HttpException(
        e?.response?.data?.message || 'VTUGate request failed',
        e?.response?.status || 500,
      );
    }
  }

  private formatPhone(phone: string): string {
    return normalizeNigerianPhoneForVtuGate(phone);
  }

  /** Keep VTUGATE `price` and `face_value` distinct. Markup uses `price` only. */
  private planPriceFields(
    plan: Record<string, unknown>,
    asString = false,
  ): { price: string | number; face_value?: number; faceValue?: number } {
    const { price, faceValue } = readProviderCatalogPrice(plan);
    const numeric = price ?? 0;
    return {
      price: asString ? String(numeric) : numeric,
      ...(faceValue == null ? {} : { face_value: faceValue, faceValue }),
    };
  }

  /** Drop in-memory VTUGate service catalogs (e.g. after provider switch / stale lists). */
  clearServicesCache() {
    this.serviceCache.clear();
    console.log('[VTUGATE] service cache cleared');
  }

  private async fetchServices(
    serviceType: ServiceCacheKey,
    options?: { forceRefresh?: boolean },
  ) {
    const cached = this.serviceCache.get(serviceType);
    const cacheValid =
      cached &&
      Date.now() - cached.fetchedAt < SERVICE_CACHE_TTL_MS &&
      cached.services.length > 0;

    if (!options?.forceRefresh && cacheValid && cached) {
      console.log('[VTUGATE] fetchServices cache hit', {
        serviceType,
        count: cached.services.length,
        ageMs: Date.now() - cached.fetchedAt,
      });
      return cached.services;
    }

    const raw = await this.post('fetchServices', '/api/v1/fetchservices', {
      service_type: serviceType,
    });
    const services = asRecordArray(raw);
    this.serviceCache.set(serviceType, {
      fetchedAt: Date.now(),
      services,
    });
    console.log('[VTUGATE] fetchServices refreshed', {
      serviceType,
      forceRefresh: Boolean(options?.forceRefresh),
      count: services.length,
      sample: services.slice(0, 3).map((s) => ({
        service_id: pickString(s, ['service_id', 'id']),
        name: pickString(s, ['name', 'disco', 'network_name', 'slug']),
      })),
    });
    return services;
  }

  private matchCableService(
    services: Record<string, unknown>[],
    provider: string,
  ): Record<string, unknown> | undefined {
    const matched = this.matchService(services, provider);
    if (matched) {
      return matched;
    }

    const key = normalizeProviderKey(provider);
    const aliases = NETWORK_ALIASES[key] ?? [key];

    return services.find((service) => {
      const labels = [
        pickNetworkName(service),
        pickString(service, ['bouquet', 'bouquet_name', 'package', 'type']),
      ].filter(Boolean) as string[];

      return labels.some((label) => {
        const normalized = normalizeProviderKey(label);
        return aliases.some(
          (alias) =>
            normalized === alias ||
            normalized.includes(alias) ||
            alias.includes(normalized),
        );
      });
    });
  }

  private matchService(
    services: Record<string, unknown>[],
    provider: string,
  ): Record<string, unknown> | undefined {
    // VTUGate airtime/data list uses network_name (mtn, airtel, glo, 9mobile).
    // The "provider" field is the upstream reseller (simservers, clubkonnect) — do not match on that.
    const byNetwork = services.find((service) => {
      const networkName = pickNetworkName(service);
      return networkName ? providerKeysMatch(provider, networkName) : false;
    });
    if (byNetwork) {
      return byNetwork;
    }

    // Electricity / cable may use disco or slug fields
    return services.find((service) => {
      const candidates = [
        pickNetworkName(service),
        pickString(service, ['disco', 'service_type', 'slug', 'code']),
      ].filter(Boolean) as string[];

      return candidates.some((c) => providerKeysMatch(provider, c));
    });
  }

  private resolveServiceId(
    services: Record<string, unknown>[],
    provider: string,
    kind: 'default' | 'cable' = 'default',
  ): string {
    const matched =
      kind === 'cable'
        ? this.matchCableService(services, provider)
        : this.matchService(services, provider);
    const id = pickString(matched ?? {}, ['service_id', 'id', 'code']);
    if (!id) {
      const available =
        services.map((s) => describeVtuGateService(s)).join(', ') || 'none';
      throw new HttpException(
        `Unknown VTUGate service for provider: ${provider}. Available services: ${available}`,
        400,
      );
    }
    return id;
  }

  async getAirtimeServices() {
    const services = await this.fetchServices('airtime');
    const data = services.map((service) => {
      const networkName = pickNetworkName(service) ?? '';
      return {
        service_id: pickString(service, ['service_id', 'id', 'code']),
        provider: networkName,
        name: networkName,
        network_name: networkName,
      };
    });
    return toTopupboxCatalogResponse(data, 'Airtime services');
  }

  async buyAirtime(payload: BuyAirtimePayload) {
    console.log('[VTUGATE] buyAirtime start', payload);
    const services = await this.fetchServices('airtime');
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, payload.provider);

    console.log('[VTUGATE] buyAirtime resolved service_id', {
      provider: payload.provider,
      serviceId,
      phone: this.formatPhone(payload.phone_number),
      amount: payload.amount,
    });

    const reference = payload.customer_reference?.trim();
    const raw = await this.post('buyAirtime', '/api/v1/buyairtime', {
      service_id: serviceId,
      phone_number: this.formatPhone(payload.phone_number),
      amount: payload.amount,
      ...(reference ? { external_reference: reference } : {}),
    });

    const mapped = await this.interpretPurchase(raw);
    console.log('[VTUGATE] buyAirtime mapped status', mapped);
    return mapped;
  }

  async buyBulkAirtime(
    payload: BuyBulkAirtimePayload,
  ): Promise<BuyBulkAirtimeResult> {
    /**
     * Prefer sequential /api/v1/buyairtime (same path as single recharge).
     * VTUGate /buybulkairtime often returns "Insufficient wallet balance!" for
     * each row even when single buys of the same total succeed.
     */
    console.log('[VTUGATE] buyBulkAirtime start (sequential buyairtime)', {
      provider: payload.provider,
      count: payload.phone_numbers?.length,
      amount: payload.amount,
    });

    const phones = (payload.phone_numbers ?? [])
      .map((p) => this.formatPhone(p))
      .filter(Boolean);
    const uniquePhones = [...new Set(phones)];
    const amount = Number(payload.amount) || 0;

    const results: BuyBulkAirtimeResultItem[] = [];

    for (const phone of uniquePhones) {
      try {
        const mapped = await this.buyAirtime({
          provider: payload.provider,
          phone_number: phone,
          amount,
          service_id: payload.service_id,
          customer_reference:
            payload.referencesByPhone?.[phone] || payload.customer_reference,
        });
        const verdict = (mapped as { verdict?: string }).verdict;
        const statusCode = String(
          (mapped as { status?: unknown })?.status ?? '',
        );
        const ok = verdict ? verdict === 'success' : statusCode === '2000';
        const pending = verdict ? verdict === 'pending' : statusCode === '3000';
        const detail = mapped as {
          message?: string;
          providerTransactionId?: string | null;
          initialStatus?: string;
          finalStatus?: string;
          chargedAmount?: number | null;
          commissionAmount?: number | null;
          faceValue?: number | null;
        };
        results.push({
          phone,
          status: ok ? 'success' : pending ? 'pending' : 'failed',
          amount,
          verdict: verdict as 'success' | 'failed' | 'pending' | undefined,
          providerTransactionId: detail.providerTransactionId,
          initialStatus: detail.initialStatus,
          finalStatus: detail.finalStatus,
          chargedAmount: detail.chargedAmount,
          commissionAmount: detail.commissionAmount,
          faceValue: detail.faceValue,
          message:
            pickString((mapped as Record<string, unknown>) ?? {}, [
              'message',
              'description',
            ]) ??
            pickString(
              (mapped as { data?: Record<string, unknown> })?.data ?? {},
              ['message', 'description', 'provider_message'],
            ) ??
            undefined,
        });
      } catch (e: unknown) {
        results.push({
          phone,
          status: 'failed',
          amount,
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
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const failedAmount = results
      .filter((r) => r.status === 'failed')
      .reduce((sum, r) => sum + Number(r.amount || 0), 0);

    let status = 'FAILED';
    if (pending > 0 && totalSuccessful === 0) {
      status = '3000';
    } else if (totalSuccessful > 0) {
      status = '2000';
    }

    const mapped: BuyBulkAirtimeResult = {
      status,
      message: `Bulk airtime processed: ${totalSuccessful} successful, ${totalFailed} failed`,
      total_requested: uniquePhones.length,
      total_successful: totalSuccessful,
      total_failed: totalFailed,
      successful_amount: successfulAmount,
      failed_amount: failedAmount,
      results,
    };

    console.log('[VTUGATE] buyBulkAirtime mapped', {
      status: mapped.status,
      total_successful: mapped.total_successful,
      total_failed: mapped.total_failed,
    });
    return mapped;
  }

  async getDataServices() {
    const services = await this.fetchServices('data');
    const data = services.map((service) => {
      const networkName = pickNetworkName(service) ?? '';
      return {
        service_id: pickString(service, ['service_id', 'id', 'code']),
        provider: networkName,
        name: networkName,
        network_name: networkName,
      };
    });
    return toTopupboxCatalogResponse(data, 'Data services');
  }

  async getDataTypes(network: string) {
    const services = await this.fetchServices('data');
    const items = services
      .filter((service) => {
        const networkName = pickNetworkName(service);
        return networkName ? providerKeysMatch(network, networkName) : false;
      })
      .map((service) => {
        const dataType = pickString(service, ['data_type', 'dataType']) ?? '';
        const serviceId =
          pickString(service, ['service_id', 'id', 'code']) ?? '';
        return {
          serviceId,
          dataType,
          label: formatDataTypeLabel(dataType),
          networkName: pickNetworkName(service),
        };
      })
      .filter((item) => item.serviceId && item.dataType);

    return {
      status: '200',
      requiresDataTypeSelection: items.length > 0,
      description: 'Data types',
      data: items,
    };
  }

  async getDataPlans(networkOrServiceId: string) {
    const services = await this.fetchServices('data');
    const serviceId = /^\d+$/.test(networkOrServiceId)
      ? networkOrServiceId
      : this.resolveServiceId(services, networkOrServiceId);

    const raw = await this.post('getDataPlans', '/api/v1/fetchdataplans', {
      service_id: serviceId,
    });

    const plans = asRecordArray(raw).map((plan) => {
      const planCode = pickString(plan, ['code', 'plan_code', 'plan_id', 'id']);
      return {
        id: pickNumber(plan, ['id', 'plan_id']) ?? planCode ?? '',
        name: pickString(plan, ['name', 'plan_name', 'description', 'label']),
        description: pickString(plan, ['description', 'label']),
        ...this.planPriceFields(plan, true),
        planId: planCode,
        tarrifTypeId: planCode,
        tariffTypeId: planCode,
      };
    });

    return {
      status: '200',
      description: 'Data plans',
      data: plans,
    };
  }

  async buyData(payload: BuyDataPayload) {
    console.log('[VTUGATE] buyData start', payload);
    const services = await this.fetchServices('data');
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, payload.provider);

    console.log('[VTUGATE] buyData resolved service_id', {
      provider: payload.provider,
      serviceId,
      plan_code: payload.plan_code,
      amount: payload.amount,
    });

    const reference = payload.customer_reference?.trim();
    const priced = vtugatePurchaseAmounts(
      'DATA',
      payload.amount,
      payload.resalePrice,
    );
    const raw = await this.post('buyData', '/api/v1/buydata', {
      service_id: serviceId,
      phone_number: this.formatPhone(payload.phone_number),
      plan_code: payload.plan_code,
      ...priced,
      ...(reference ? { external_reference: reference } : {}),
    });

    const mapped = await this.interpretPurchase(raw);
    console.log('[VTUGATE] buyData mapped status', mapped);
    return mapped;
  }

  async getElectricityServices() {
    // Always re-fetch electricity catalog so live never serves a stale disco list.
    const services = await this.fetchServices('electricity', {
      forceRefresh: true,
    });

    const data = services.map((service, index) => {
      const serviceId =
        pickNumber(service, ['service_id']) ??
        pickNumber(service, ['id', 'billerId']) ??
        index + 1;
      const serviceType =
        pickString(service, [
          'disco',
          'network_name',
          'service_type',
          'slug',
          'code',
          'name',
        ]) ?? 'unknown';
      const name =
        pickString(service, ['name', 'service_name', 'label', 'disco']) ??
        serviceType;

      return {
        name,
        serviceType,
        billerId: serviceId,
        productId:
          pickNumber(service, ['product_id', 'productId']) ?? index + 1,
        service_id: String(serviceId),
      };
    });

    console.log('[VTUGATE] getElectricityServices mapped', {
      count: data.length,
      first: data[0] ?? null,
    });

    return toTopupboxCatalogResponse(data, 'Electricity billers');
  }

  async verifyElectricity(payload: VerifyElectricityPayload) {
    const services = await this.fetchServices('electricity');
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, payload.disco);

    const raw = await this.post(
      'verifyElectricity',
      '/api/v1/verifyelectricity',
      {
        service_id: serviceId,
        meter_no: payload.meter_no,
        disco: payload.disco,
      },
    );
    console.log('[VTUGATE] meter validate response:', raw);

    if (!isVtuGateSuccess(raw)) {
      const o = (raw ?? {}) as Record<string, unknown>;
      return {
        status: String(o.status ?? '400'),
        description:
          pickString(o, ['message', 'description', 'error']) ??
          'Meter validation failed',
        data: asRecordArray(raw),
      };
    }

    const account = extractVtuGateRecord(raw);
    const customerName =
      pickString(account, [
        'customer_name',
        'customerName',
        'name',
        'meter_name',
      ]) ?? null;

    return toTopupboxCatalogResponse(
      [
        {
          id: pickNumber(account, ['id']) ?? 1,
          price: pickNumber(account, ['price', 'amount']) ?? 0,
          balance: pickNumber(account, ['balance']) ?? 0,
          hasDiscount: false,
          code: pickString(account, ['code']),
          name: customerName,
          customerName,
          serviceType: payload.disco,
          description: pickString(account, ['description', 'message']),
          accountNumber: payload.meter_no,
          accountStatus: pickString(account, ['account_status', 'status']),
          customerNumber: pickString(account, ['customer_number', 'phone']),
          serviceAddress: pickString(account, [
            'cust_address',
            'customer_address',
            'serviceAddress',
            'service_address',
            'address',
          ]),
          currentBouquet: null,
        },
      ],
      pickString((raw as Record<string, unknown>) ?? {}, [
        'message',
        'description',
      ]) ?? 'Meter validated',
    );
  }

  private pickTransactionStatusBody(
    raw: unknown,
    customerReference?: string,
  ): Record<string, string> | null {
    const rec = extractVtuGateRecord(raw);
    const root = (raw && typeof raw === 'object' ? raw : {}) as Record<
      string,
      unknown
    >;
    const transactionId =
      pickString(rec, ['transaction_id', 'transactionId', 'trans_id']) ??
      pickString(root, ['transaction_id', 'transactionId', 'trans_id']);
    if (transactionId && transactionId !== customerReference?.trim()) {
      return { transaction_id: transactionId };
    }
    const externalReference =
      pickString(rec, ['external_reference', 'externalReference']) ??
      customerReference?.trim();
    if (externalReference) {
      return { external_reference: externalReference };
    }
    return null;
  }

  private async requeryElectricityPurchase(
    raw: unknown,
    customerReference?: string,
  ): Promise<unknown | null> {
    return this.requeryPurchase(raw, customerReference);
  }

  async queryPurchaseStatus(requestId: string): Promise<unknown | null> {
    const id = String(requestId || '').trim();
    if (!id) {
      return null;
    }
    try {
      const body: Record<string, string> = { requery: 'false' };
      if (id.startsWith('tx_')) {
        body.external_reference = id;
      } else {
        body.transaction_id = id;
      }
      return await this.post(
        'transactionStatus',
        '/api/v1/transactionstatus',
        body,
      );
    } catch (err) {
      console.warn('[VTUGATE] transactionstatus lookup failed', {
        request_id: id,
        error: err instanceof Error ? err.message : err,
      });
      return null;
    }
  }

  private async requeryPurchase(
    raw: unknown,
    customerReference?: string,
  ): Promise<unknown | null> {
    const body = this.pickTransactionStatusBody(raw, customerReference);
    if (!body) {
      return null;
    }
    try {
      const statusRaw = await this.post(
        'transactionStatus',
        '/api/v1/transactionstatus',
        { ...body, requery: 'false' },
        8000,
      );
      return statusRaw;
    } catch (err) {
      console.warn('[VTUGATE] transactionstatus requery failed', {
        body,
        error: err instanceof Error ? err.message : err,
      });
      return null;
    }
  }

  private interpretPurchase(raw: unknown) {
    const verdict = classifyVtuGateOutcome(raw);
    const mapped = toTopupboxPurchaseStatus(raw);
    const status =
      verdict === 'success' ? '2000' : verdict === 'failed' ? 'FAILED' : '3000';
    const record = extractVtuGateRecord(raw);
    const faceValue = pickNumber(record, ['face_value', 'faceValue']);
    return {
      ...mapped,
      status,
      verdict,
      providerTransactionId: providerTransactionId(raw),
      initialStatus: providerStatusLabel(raw),
      finalStatus: providerStatusLabel(raw),
      observedRaw: raw,
      chargedAmount: readChargedAmount(record),
      commissionAmount: readProviderCommission(record),
      ...(faceValue == null ? {} : { faceValue }),
    };
  }

  async buyElectricity(payload: BuyElectricityPayload) {
    console.log('[VTUGATE] buyElectricity start', payload);
    const services = await this.fetchServices('electricity');
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, payload.disco);

    console.log('[VTUGATE] buyElectricity resolved service_id', {
      disco: payload.disco,
      serviceId,
      meter_no: payload.meter_no,
      amount: payload.amount,
      phone: this.formatPhone(payload.phone_number),
    });

    const reference = payload.customer_reference?.trim();
    const raw = await this.post('buyElectricity', '/api/v1/buyelectricity', {
      service_id: serviceId,
      meter_no: payload.meter_no,
      disco: payload.disco,
      amount: payload.amount,
      phone_number: this.formatPhone(payload.phone_number),
      ...(reference ? { external_reference: reference } : {}),
    });

    const mapped = await this.interpretPurchase(raw);
    const paidAmount = Number(payload.amount);
    const observed =
      mapped.observedRaw && typeof mapped.observedRaw === 'object'
        ? mapped.observedRaw
        : raw;
    let settlement = extractElectricitySettlement(observed, paidAmount);

    if (
      !settlement.isDebtPayment &&
      (!settlement.units || !settlement.token) &&
      isVtuGateSuccess(raw)
    ) {
      const requery = await this.requeryElectricityPurchase(
        raw,
        payload.customer_reference,
      );
      if (requery) {
        const fromRequery = extractElectricitySettlement(requery, paidAmount);
        settlement = {
          ...settlement,
          units: fromRequery.units || settlement.units,
          token: fromRequery.token || settlement.token,
          customerAddress:
            fromRequery.customerAddress || settlement.customerAddress,
          customerName: fromRequery.customerName || settlement.customerName,
          debtBefore: fromRequery.debtBefore ?? settlement.debtBefore,
          debtRemaining: fromRequery.debtRemaining ?? settlement.debtRemaining,
          paymentUsedFor:
            fromRequery.paymentUsedFor || settlement.paymentUsedFor,
          isDebtPayment: fromRequery.isDebtPayment || settlement.isDebtPayment,
          message: fromRequery.message || settlement.message,
        };
      }
    }

    const storedUnits = settlement.isDebtPayment ? null : settlement.units;

    console.log('[VTUGATE] buyElectricity extracted delivery details', {
      units: settlement.units,
      token: settlement.token ? `${settlement.token.slice(0, 6)}…` : null,
      paymentUsedFor: settlement.paymentUsedFor,
      isDebtPayment: settlement.isDebtPayment,
      debtBefore: settlement.debtBefore,
      debtRemaining: settlement.debtRemaining,
      customerAddress: settlement.customerAddress,
    });

    return {
      ...mapped,
      units: storedUnits,
      token: settlement.isDebtPayment ? null : settlement.token,
      electricityToken: settlement.isDebtPayment ? null : settlement.token,
      paymentUsedFor: settlement.paymentUsedFor,
      isDebtPayment: settlement.isDebtPayment,
      debtBefore: settlement.debtBefore,
      debtRemaining: settlement.debtRemaining,
      serviceAddress: settlement.customerAddress,
      meterCustomerName: settlement.customerName,
      providerMessage: settlement.message,
    };
  }

  async getCableProviders() {
    const services = await this.fetchServices('tv');
    const data = services.map((service) => {
      const tvName =
        pickString(service, [
          'tv_name',
          'network_name',
          'slug',
          'name',
          'label',
        ]) ?? '';
      const serviceId = pickString(service, ['service_id', 'id', 'code']) ?? '';
      return {
        service_id: serviceId,
        // serviceId,
        // tv_name: tvName,
        name: tvName,
        network_name: tvName,
        provider: pickString(service, ['provider']) ?? '',
        commission_type: pickString(service, ['commission_type']),
        commission_value: pickNumber(service, ['commission_value']),
      };
    });
    console.log('[VTUGATE] getCableProviders', {
      count: data.length,
      sample: data.slice(0, 3),
    });
    return toTopupboxCatalogResponse(data, 'Cable TV providers');
  }

  async getCableServices(serviceType = 'dstv') {
    const services = await this.fetchServices('tv');
    const filtered = serviceType
      ? services.filter((service) => {
          const label = pickNetworkName(service) ?? '';
          return providerKeysMatch(serviceType, label);
        })
      : services;

    const plans = filtered.flatMap((service) => {
      const provider =
        pickString(service, ['slug', 'name', 'provider']) ?? serviceType;
      return asRecordArray(service.plans ?? service.packages).map((plan) => ({
        code:
          pickString(plan, ['plan_code', 'code', 'product_code', 'id']) ?? '',
        name: pickString(plan, ['plan_name', 'name', 'description']) ?? '',
        ...this.planPriceFields(plan),
        monthsPaidFor: pickNumber(plan, ['months', 'monthsPaidFor']) ?? 1,
        provider,
      }));
    });

    if (plans.length) {
      return toTopupboxCatalogResponse(plans, 'Cable packages');
    }

    const serviceId = this.resolveServiceId(services, serviceType, 'cable');
    return this.getCablePlans(serviceId);
  }

  async getCablePlans(provider: string) {
    const services = await this.fetchServices('tv');
    const serviceId = /^\d+$/.test(provider)
      ? provider
      : this.resolveServiceId(services, provider, 'cable');

    const raw = await this.post('getCablePlans', '/api/v1/fetchdataplans', {
      service_id: serviceId,
    });

    const plans = asRecordArray(raw).map((plan) => ({
      code: pickString(plan, ['plan_code', 'code', 'product_code', 'id']) ?? '',
      name: pickString(plan, ['plan_name', 'name', 'description']) ?? '',
      ...this.planPriceFields(plan),
      monthsPaidFor: pickNumber(plan, ['months', 'monthsPaidFor']) ?? 1,
    }));

    return toTopupboxCatalogResponse(plans, 'Cable plans');
  }

  async verifyCableTv(payload: VerifyCableTvPayload) {
    const services = await this.fetchServices('tv');
    const provider = payload.provider ?? 'dstv';
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, provider, 'cable');

    const raw = await this.post('verifyCableTv', '/api/v1/verifycabletv', {
      service_id: serviceId,
      phone: this.formatPhone(payload.phone),
      smartcard_number: payload.smartcard_number,
    });
    console.log('[VTUGATE] cable validate response:', raw);

    if (!isVtuGateSuccess(raw)) {
      const o = (raw ?? {}) as Record<string, unknown>;
      const nested = extractVtuGateRecord(raw);
      return {
        status: '400',
        description:
          pickString(nested, ['provider_message', 'message', 'description']) ??
          pickString(o, ['message', 'description', 'error']) ??
          'Cable validation failed',
        data: [],
      };
    }

    const account = extractVtuGateRecord(raw);
    const customerName =
      pickString(account, [
        'smartcard_name',
        'smartcardName',
        'customer_name',
        'customerName',
        'name',
        'CustomerName',
      ]) ?? '';

    const cablePlans = asRecordArray(account).map((plan) => ({
      code: pickString(plan, ['code', 'plan_code', 'product_code']) ?? '',
      name: pickString(plan, ['name', 'plan_name', 'description']) ?? '',
      ...this.planPriceFields(plan),
      monthsPaidFor: pickNumber(plan, ['months', 'monthsPaidFor']) ?? 1,
      serviceId: pickString(plan, ['service_id', 'serviceId']) ?? serviceId,
    }));

    return {
      ...toTopupboxCatalogResponse(
        [
          {
            id: pickNumber(account, ['id']) ?? 1,
            price: pickNumber(account, ['price', 'amount']) ?? 0,
            code: pickString(account, ['code', 'plan_code', 'product_code']),
            name: customerName,
            customerName,
            customerNumber: pickString(account, [
              'customer_number',
              'customerNumber',
              'phone',
              'phone_number',
            ]),
            serviceType: provider,
            accountNumber:
              pickString(account, ['smartcard_number', 'account_number']) ??
              payload.smartcard_number,
            currentBouquet: pickString(account, [
              'current_bouquet',
              'currentBouquet',
              'bouquet',
              'product_name',
            ]),
          },
        ],
        pickString((raw as Record<string, unknown>) ?? {}, [
          'message',
          'description',
        ]) ?? 'Cable validated',
      ),
      plans: cablePlans,
    };
  }

  async buyCableTv(payload: BuyCableTvPayload) {
    console.log('[VTUGATE] buyCableTv start', payload);
    const services = await this.fetchServices('tv');
    const provider = payload.provider ?? 'dstv';
    const serviceId =
      payload.service_id ?? this.resolveServiceId(services, provider, 'cable');

    console.log('[VTUGATE] buyCableTv resolved service_id', {
      provider,
      serviceId,
      plan_code: payload.plan_code,
      amount: payload.amount,
    });

    const requestId = payload.customer_reference?.trim();
    const priced = vtugatePurchaseAmounts(
      'CABLE',
      payload.amount,
      payload.resalePrice,
    );
    const raw = await this.post('buyCableTv', '/api/v1/buycabletv', {
      service_id: serviceId,
      phone: this.formatPhone(payload.phone),
      smartcard_number: payload.smartcard_number,
      plan_code: payload.plan_code,
      plan_name: payload.plan_name ?? payload.plan_code,
      ...priced,
      ...(requestId ? { external_reference: requestId } : {}),
    });

    const mapped = await this.interpretPurchase(raw);
    console.log('[VTUGATE] buyCableTv mapped status', mapped);
    return mapped;
  }

  /**
   * VTUGate fetchservices returns the buyeducation `product_code` (e.g. nabteb_pin).
   * geteducationtypeprice only returns a display `type` (e.g. nabteb) — do not send that to buy.
   */
  private async resolveEducationProductCode(
    serviceId: string | number,
    fallback?: string,
  ): Promise<string> {
    const services = await this.fetchServices('education');
    const matched = services.find((service) => {
      const id = pickString(service, ['service_id', 'id', 'code']);
      return id !== null && String(id) === String(serviceId);
    });
    const fromCatalog =
      pickString(matched ?? {}, ['product_code', 'productCode']) ?? '';
    if (fromCatalog) {
      return fromCatalog;
    }

    const raw = (fallback ?? '').trim();
    if (!raw) {
      return '';
    }

    // Last-resort: "nabteb" / "neco pin" → nabteb_pin / neco_pin
    const normalized = raw.toLowerCase().replace(/\s+/g, '_');
    if (normalized.includes('_pin') || normalized.includes('-')) {
      return normalized;
    }
    return `${normalized}_pin`;
  }

  async getEducationServices() {
    const services = await this.fetchServices('education');
    const data = services.map((service) => {
      const networkName =
        pickString(service, [
          'service_name',
          'edu_type',
          'network_name',
          'name',
          'label',
        ]) ??
        pickNetworkName(service) ??
        '';
      const serviceId = pickString(service, ['service_id', 'id', 'code']) ?? '';
      const productCode =
        pickString(service, ['product_code', 'productCode']) ?? '';
      return {
        serviceId,
        provider:
          pickString(service, ['provider']) || networkName || 'education',
        name: networkName || serviceId,
        networkName,
        productCode,
        eduType: pickString(service, ['edu_type']),
        commissionType: pickString(service, ['commission_type']),
        commissionValue: pickNumber(service, ['commission_value']),
      };
    });
    return toTopupboxCatalogResponse(data, 'Education services');
  }

  async getEducationPrice(payload: GetEducationPricePayload) {
    console.log('[VTUGATE] getEducationPrice start', payload);
    const raw = await this.post(
      'getEducationPrice',
      '/api/v1/geteducationtypeprice',
      {
        service_id: Number(payload.service_id),
      },
    );

    if (!isVtuGateSuccess(raw)) {
      const o = (raw ?? {}) as Record<string, unknown>;
      return {
        status: String(o.status ?? '400'),
        description:
          pickString(o, ['message', 'description', 'error']) ??
          'Failed to fetch education price',
        data: [],
      };
    }

    const record = extractVtuGateRecord(raw);
    const typeLabel = pickString(record, ['type', 'name', 'description']) ?? '';
    const productCode = await this.resolveEducationProductCode(
      payload.service_id,
      typeLabel,
    );
    const priceFields = this.planPriceFields(record);

    console.log('[VTUGATE] getEducationPrice resolved product_code', {
      service_id: payload.service_id,
      typeLabel,
      productCode,
      price: priceFields.price,
      faceValue: priceFields.faceValue ?? null,
    });

    return {
      status: '200',
      description:
        pickString((raw as Record<string, unknown>) ?? {}, [
          'message',
          'description',
        ]) ?? 'Education type price fetched successfully',
      data: [
        {
          serviceId: String(payload.service_id),
          type: typeLabel,
          productCode,
          ...priceFields,
          description: pickString(record, ['description', 'provider_message']),
          providerStatus: record.provider_status,
          providerMessage: pickString(record, ['provider_message']),
        },
      ],
    };
  }

  async buyEducation(payload: BuyEducationPayload) {
    console.log('[VTUGATE] buyEducation start', payload);
    const productCode = await this.resolveEducationProductCode(
      payload.service_id,
      payload.product_code,
    );
    console.log('[VTUGATE] buyEducation resolved product_code', {
      service_id: payload.service_id,
      requested: payload.product_code,
      productCode,
    });

    const reference = payload.customer_reference?.trim();
    const priced = vtugatePurchaseAmounts(
      'EDUCATION',
      payload.amount ?? 0,
      payload.resalePrice,
    );
    const raw = await this.post('buyEducation', '/api/v1/buyeducation', {
      service_id: Number(payload.service_id),
      phone: this.formatPhone(payload.phone),
      quantity: Number(payload.quantity),
      product_code: productCode,
      ...priced,
      ...(reference ? { external_reference: reference } : {}),
    });

    const mapped = await this.interpretPurchase(raw);
    console.log('[VTUGATE] buyEducation mapped status', mapped);
    return mapped;
  }

  async requestVirtualAccount(payload: {
    external_ref: string;
    firstname: string;
    middlename?: string;
    lastname: string;
    phone: string;
    email: string;
    bvn: string;
  }) {
    return this.post(
      'requestVirtualAccount',
      '/api/v1/customers/virtual-account',
      {
        external_ref: payload.external_ref,
        firstname: payload.firstname,
        middlename: payload.middlename || '',
        lastname: payload.lastname,
        phone: this.formatPhone(payload.phone),
        email: payload.email,
        bvn: payload.bvn,
      },
    );
  }

  async listCustomers(payload?: { page?: number; limit?: number }) {
    const body: Record<string, string | number> = {};
    if (payload?.page != null) body.page = payload.page;
    if (payload?.limit != null) body.limit = payload.limit;
    return this.post('listCustomers', '/api/v1/customers/list', body);
  }

  /** Merchant profile (business name, email). Used to match the API key to an environment. */
  async accountDetails() {
    return this.post('accountDetails', '/api/v1/accountdetails', {});
  }

  async setWebhookUrl(webhookUrl: string) {
    return this.post('setWebhookUrl', '/api/v1/webhook-url/set', {
      webhook_url: webhookUrl,
    });
  }

  async customerFundingHistory(payload?: {
    page?: number;
    limit?: number;
    external_ref?: string;
  }) {
    const body: Record<string, string | number> = {};
    if (payload?.page != null) body.page = payload.page;
    if (payload?.limit != null) body.limit = payload.limit;
    if (payload?.external_ref) body.external_ref = payload.external_ref;
    return this.post(
      'customerFundingHistory',
      '/api/v1/customers/funding-history',
      body,
    );
  }
}
