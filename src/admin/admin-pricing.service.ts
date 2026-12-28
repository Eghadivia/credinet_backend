/* eslint-disable @typescript-eslint/restrict-template-expressions */

import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { ProviderResolverService } from 'src/integrations/provider-resolver.service';
import { PricingMarkup, ServiceType } from '@prisma/client';
import { UpdatePricingMarkupDto } from './dto/update-pricing-markup.dto';
import {
  AIRTIME_MARKUP_FALLBACKS,
  CABLE_MARKUP_FALLBACKS,
  DATA_MARKUP_FALLBACKS,
  EDUCATION_MARKUP_FALLBACKS,
} from './pricing-markup.constants';
import {
  computeFinalPrice,
  normalizeProvider,
} from 'src/pricing/pricing-markup.util';

const SERVICE_NAMES: Record<ServiceType, string> = {
  [ServiceType.AIRTIME]: 'Airtime',
  [ServiceType.DATA]: 'Data Bundle',
  [ServiceType.CABLE]: 'Cable Subscription',
  [ServiceType.ELECTRICITY]: 'Electricity Payment',
  [ServiceType.EDUCATION]: 'Education Pins',
};

export const SERVICE_PROVIDERS: Record<ServiceType, string[]> = {
  AIRTIME: [...AIRTIME_MARKUP_FALLBACKS],
  DATA: [...DATA_MARKUP_FALLBACKS],
  CABLE: [...CABLE_MARKUP_FALLBACKS],
  ELECTRICITY: [],
  EDUCATION: EDUCATION_MARKUP_FALLBACKS.map((p) => p.slug),
};

export type PricingCatalogRow = {
  id: string;
  serviceType: ServiceType;
  serviceName: string;
  provider: string;
  providerName: string;
  planId: string;
  planName: string | null;
  basePrice: number | null;
  markupPercent: number;
  finalPrice: number | null;
  pricingModel: 'plan' | 'provider';
};

type ServiceMarkupRecord = Pick<
  PricingMarkup,
  'id' | 'serviceType' | 'provider' | 'markupPercent'
>;

type CatalogSeed = Omit<
  PricingCatalogRow,
  'id' | 'markupPercent' | 'finalPrice'
>;

function getServiceName(serviceType: ServiceType): string {
  return SERVICE_NAMES[serviceType];
}

function displayProvider(p: string): string {
  const n = normalizeProvider(p);
  const map: Record<string, string> = {
    mtn: 'MTN',
    airtel: 'Airtel',
    glo: 'Glo',
    '9mobile': '9mobile',
    etisalat: '9mobile',
    dstv: 'DSTV',
    gotv: 'GOtv',
    startimes: 'StarTimes',
    waec: 'WAEC',
    neco: 'NECO',
    nabteb: 'NABTEB',
    waec_registration: 'WAEC Registration PIN',
  };
  if (map[n]) {
    return map[n];
  }
  if (!p.trim()) {
    return '-';
  }
  return p.trim();
}

export { computeFinalPrice };

function pickNumber(
  obj: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      return v;
    }
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.replace(/,/g, ''));
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  return null;
}

function pickString(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) {
      return v.trim();
    }
    if (typeof v === 'number') {
      return String(v);
    }
  }
  return null;
}

function asRecordArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.filter((x) => x && typeof x === 'object') as Record<
      string,
      unknown
    >[];
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const key of [
      'data',
      'plans',
      'products',
      'pricePoints',
      'items',
      'result',
      'content',
    ]) {
      const inner = o[key];
      if (Array.isArray(inner)) {
        return inner.filter((x) => x && typeof x === 'object') as Record<
          string,
          unknown
        >[];
      }
    }
    if (o.status && Array.isArray(o.message)) {
      return o.message.filter((x) => x && typeof x === 'object') as Record<
        string,
        unknown
      >[];
    }
  }
  return [];
}

function scoreDisplayName(name: string): number {
  let score = name.length;
  if (/[A-Z]/.test(name)) {
    score += 5;
  }
  if (!/_/.test(name)) {
    score += 3;
  }
  return score;
}

@Injectable()
export class AdminPricingService {
  private readonly logger = new Logger(AdminPricingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providerResolver: ProviderResolverService,
  ) {}

  async listPricing(filters?: {
    serviceType?: ServiceType;
    provider?: string;
  }): Promise<{
    items: PricingCatalogRow[];
    markupsByServiceType: Record<ServiceType, number>;
  }> {
    const catalog = await this.buildCatalogFromProvider(filters);
    const markupByProvider = await this.loadMarkupsByProvider(
      filters?.serviceType,
    );

    const items = this.collapseToProviderRows(
      catalog.map((row) => this.applyProviderMarkup(row, markupByProvider)),
    );

    const markupsByServiceType = Object.values(ServiceType).reduce(
      (acc, type) => {
        const providerMarkups = [...markupByProvider.values()].filter(
          (m) => m.serviceType === type,
        );
        const avg =
          providerMarkups.length > 0
            ? providerMarkups.reduce(
                (sum, m) => sum + Number(m.markupPercent),
                0,
              ) / providerMarkups.length
            : 0;
        acc[type] = avg;
        return acc;
      },
      {} as Record<ServiceType, number>,
    );

    return { items, markupsByServiceType };
  }

  async updateMarkup(dto: UpdatePricingMarkupDto) {
    const serviceType = dto.serviceType;
    const provider = normalizeProvider(dto.provider);

    if (!provider) {
      throw new BadRequestException('Provider is required');
    }

    const record = await this.prisma.pricingMarkup.upsert({
      where: {
        serviceType_provider: {
          serviceType,
          provider,
        },
      },
      update: {
        markupPercent: dto.markupPercent,
        updatedAt: new Date(),
      },
      create: {
        serviceType,
        provider,
        markupPercent: dto.markupPercent,
        updatedAt: new Date(),
      },
    });

    return record;
  }

  private markupKey(serviceType: ServiceType, provider: string): string {
    return `${serviceType}:${normalizeProvider(provider)}`;
  }

  /** One admin markup row per service type + provider. */
  private collapseToProviderRows(
    rows: PricingCatalogRow[],
  ): PricingCatalogRow[] {
    const byProvider = new Map<string, PricingCatalogRow>();
    for (const row of rows) {
      const key = this.markupKey(row.serviceType, row.provider);
      const existing = byProvider.get(key);
      if (!existing) {
        byProvider.set(key, {
          ...row,
          provider: normalizeProvider(row.provider),
        });
        continue;
      }

      if (
        scoreDisplayName(row.providerName) >
        scoreDisplayName(existing.providerName)
      ) {
        byProvider.set(key, {
          ...existing,
          providerName: row.providerName,
          planName: row.planName ?? existing.planName,
        });
      }
    }
    return Array.from(byProvider.values());
  }

  private applyProviderMarkup(
    row: CatalogSeed,
    markupByProvider: Map<string, ServiceMarkupRecord>,
  ): PricingCatalogRow {
    const provider = normalizeProvider(row.provider);
    const stored = markupByProvider.get(
      this.markupKey(row.serviceType, provider),
    );
    const markupPercent = Number(stored?.markupPercent ?? 0);
    return {
      ...row,
      provider,
      id: stored?.id ?? `${row.serviceType}-${provider}`,
      markupPercent,
      finalPrice: computeFinalPrice(row.basePrice, markupPercent),
    };
  }

  private async loadMarkupsByProvider(
    serviceType?: ServiceType,
  ): Promise<Map<string, ServiceMarkupRecord>> {
    const rows = (await this.prisma.pricingMarkup.findMany({
      where: serviceType ? { serviceType } : undefined,
    })) as unknown as ServiceMarkupRecord[];

    return new Map(
      rows.map((m) => [this.markupKey(m.serviceType, m.provider), m]),
    );
  }

  private async buildCatalogFromProvider(filters?: {
    serviceType?: ServiceType;
    provider?: string;
  }): Promise<CatalogSeed[]> {
    const rows: CatalogSeed[] = [];
    const providerFilter = filters?.provider
      ? normalizeProvider(filters.provider)
      : undefined;

    const include = (type: ServiceType) =>
      !filters?.serviceType || filters.serviceType === type;

    if (include(ServiceType.AIRTIME)) {
      rows.push(...(await this.fetchAirtimeProviders(providerFilter)));
    }

    if (include(ServiceType.DATA)) {
      rows.push(...(await this.fetchDataProviders(providerFilter)));
    }

    if (include(ServiceType.CABLE)) {
      rows.push(...(await this.fetchCableProviders(providerFilter)));
    }

    if (include(ServiceType.ELECTRICITY)) {
      rows.push(...(await this.fetchElectricityProviders(providerFilter)));
    }

    if (include(ServiceType.EDUCATION)) {
      rows.push(...(await this.fetchEducationProviders(providerFilter)));
    }

    return rows;
  }

  private providerRow(
    serviceType: ServiceType,
    provider: string,
    providerName?: string,
  ): CatalogSeed {
    const slug = normalizeProvider(provider);
    return {
      serviceType,
      serviceName: getServiceName(serviceType),
      provider: slug,
      providerName: providerName?.trim() || displayProvider(provider),
      planId: '',
      planName: null,
      basePrice: null,
      pricingModel: 'provider',
    };
  }

  private filterByProvider(rows: CatalogSeed[], providerFilter?: string) {
    return providerFilter
      ? rows.filter((r) => r.provider === providerFilter)
      : rows;
  }

  private async fetchAirtimeProviders(
    providerFilter?: string,
  ): Promise<CatalogSeed[]> {
    try {
      const utilityProvider = await this.providerResolver.getProvider();
      const raw = await utilityProvider.getAirtimeServices();
      const services = asRecordArray(raw);
      const rows = services
        .map((service) => {
          const name =
            pickString(service, [
              'name',
              'network_name',
              'provider',
              'label',
            ]) ?? '';
          if (!name) {
            return null;
          }
          return this.providerRow(ServiceType.AIRTIME, name, name);
        })
        .filter(Boolean) as CatalogSeed[];

      if (rows.length) {
        return this.filterByProvider(rows, providerFilter);
      }
    } catch (e) {
      this.logger.warn(`Airtime providers fetch failed: ${e}`);
    }

    return this.filterByProvider(
      AIRTIME_MARKUP_FALLBACKS.map((p) =>
        this.providerRow(ServiceType.AIRTIME, p),
      ),
      providerFilter,
    );
  }

  private async fetchDataProviders(
    providerFilter?: string,
  ): Promise<CatalogSeed[]> {
    try {
      const utilityProvider = await this.providerResolver.getProvider();
      const raw = await utilityProvider.getDataServices();
      const services = asRecordArray(raw);
      const rows = services
        .map((service) => {
          const name =
            pickString(service, [
              'name',
              'network_name',
              'provider',
              'label',
            ]) ?? '';
          if (!name) {
            return null;
          }
          return this.providerRow(ServiceType.DATA, name, name);
        })
        .filter(Boolean) as CatalogSeed[];

      if (rows.length) {
        return this.filterByProvider(rows, providerFilter);
      }
    } catch (e) {
      this.logger.warn(`Data providers fetch failed: ${e}`);
    }

    return this.filterByProvider(
      DATA_MARKUP_FALLBACKS.map((p) => this.providerRow(ServiceType.DATA, p)),
      providerFilter,
    );
  }

  private async fetchCableProviders(
    providerFilter?: string,
  ): Promise<CatalogSeed[]> {
    try {
      const utilityProvider = await this.providerResolver.getProvider();
      const raw = await utilityProvider.getCableProviders();
      const services = asRecordArray(raw);
      const rows = services
        .map((service) => {
          const name =
            pickString(service, [
              'name',
              'network_name',
              'tv_name',
              'provider',
              'label',
            ]) ?? '';
          if (!name) {
            return null;
          }
          return this.providerRow(ServiceType.CABLE, name, name);
        })
        .filter(Boolean) as CatalogSeed[];

      if (rows.length) {
        return this.filterByProvider(rows, providerFilter);
      }
    } catch (e) {
      this.logger.warn(`Cable providers fetch failed: ${e}`);
    }

    return this.filterByProvider(
      CABLE_MARKUP_FALLBACKS.map((p) => this.providerRow(ServiceType.CABLE, p)),
      providerFilter,
    );
  }

  private async fetchElectricityProviders(
    providerFilter?: string,
  ): Promise<CatalogSeed[]> {
    try {
      const utilityProvider = await this.providerResolver.getProvider();
      const raw = await utilityProvider.getElectricityServices();
      const billers = asRecordArray(raw);
      const rows = billers
        .map((biller) => {
          const slug =
            pickString(biller, [
              'serviceType',
              'service_type',
              'disco',
              'code',
              'slug',
              'id',
            ]) ?? '';
          const name =
            pickString(biller, [
              'name',
              'billerName',
              'label',
              'disco',
              'serviceType',
            ]) ?? slug;
          if (!slug && !name) {
            return null;
          }
          return this.providerRow(
            ServiceType.ELECTRICITY,
            slug || name,
            name || slug,
          );
        })
        .filter(Boolean) as CatalogSeed[];

      if (rows.length) {
        return this.filterByProvider(rows, providerFilter);
      }
    } catch (e) {
      this.logger.warn(`Electricity billers fetch failed: ${e}`);
    }

    return [];
  }

  private async fetchEducationProviders(
    providerFilter?: string,
  ): Promise<CatalogSeed[]> {
    try {
      const utilityProvider = await this.providerResolver.getProvider();
      const raw = await utilityProvider.getEducationServices();
      const services = asRecordArray(raw);
      const rows = services
        .map((service) => {
          const productCode =
            pickString(service, ['product_code', 'productCode']) ?? '';
          const name =
            pickString(service, [
              'name',
              'network_name',
              'service_name',
              'edu_type',
              'label',
              'provider',
            ]) ?? '';
          const slugSource = productCode || name;
          if (!slugSource) {
            return null;
          }
          return this.providerRow(
            ServiceType.EDUCATION,
            slugSource,
            name || slugSource,
          );
        })
        .filter(Boolean) as CatalogSeed[];

      if (rows.length) {
        return this.filterByProvider(rows, providerFilter);
      }
    } catch (e) {
      this.logger.warn(`Education services fetch failed: ${e}`);
    }

    return this.filterByProvider(
      EDUCATION_MARKUP_FALLBACKS.map((p) =>
        this.providerRow(ServiceType.EDUCATION, p.slug, p.name),
      ),
      providerFilter,
    );
  }
}
