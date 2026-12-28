export type UtilityProviderName = 'TOPUPBOX' | 'VTUGATE';

export interface BuyAirtimePayload {
  provider: string;
  phone_number: string;
  amount: number;
  service_id?: string;
  customer_reference?: string;
}

export interface BuyBulkAirtimePayload {
  provider: string;
  phone_numbers: string[];
  amount: number;
  service_id?: string;
  customer_reference?: string;
  referencesByPhone?: Record<string, string>;
}

export interface BuyBulkAirtimeResultItem {
  phone: string;
  status: 'success' | 'failed' | 'pending';
  amount: number;
  message?: string;
  transaction_id?: string | number;
  verdict?: 'success' | 'failed' | 'pending';
  providerTransactionId?: string | null;
  initialStatus?: string;
  finalStatus?: string;
  chargedAmount?: number | null;
  commissionAmount?: number | null;
  faceValue?: number | null;
}

export interface BuyBulkAirtimeResult {
  /** TopupBox-compatible overall status: 2000 success (any), 3000 retry, FAILED */
  status: string;
  message?: string;
  total_requested: number;
  total_successful: number;
  total_failed: number;
  successful_amount: number;
  failed_amount: number;
  results: BuyBulkAirtimeResultItem[];
  data?: unknown;
}

export interface BuyDataPayload {
  provider: string;
  phone_number: string;
  amount: number;
  plan_code: string;
  service_id?: string;
  customer_reference?: string;
  /** Customer charge. Sent as VTUGATE resale_price (may exceed face_value). */
  resalePrice?: number | null;
}

export interface VerifyElectricityPayload {
  service_id?: string | number;
  meter_no: string;
  disco: string;
}

export interface BuyElectricityPayload {
  service_id?: string | number;
  meter_no: string;
  disco: string;
  amount: number;
  phone_number: string;
  customer_reference?: string;
}

export interface VerifyCableTvPayload {
  service_id?: string | number;
  phone: string;
  smartcard_number: string;
  provider?: string;
}

export interface BuyCableTvPayload {
  service_id?: string | number;
  phone: string;
  smartcard_number: string;
  amount: number;
  plan_code: string;
  plan_name?: string;
  provider?: string;
  customer_reference?: string;
  /** Customer charge. Sent as VTUGATE resale_price (may exceed face_value). */
  resalePrice?: number | null;
}

export interface GetEducationPricePayload {
  service_id: string | number;
}

export interface BuyEducationPayload {
  service_id: string | number;
  phone: string;
  quantity: number;
  product_code: string;
  /** Provider/base price for the whole order (unit price × quantity). Sent as VTUGATE amount. */
  amount?: number;
  customer_reference?: string;
  /** Total charged to the customer. Sent as VTUGATE resale_price. */
  resalePrice?: number | null;
}

export interface UtilityProvider {
  getAirtimeServices(): Promise<unknown>;
  buyAirtime(payload: BuyAirtimePayload): Promise<unknown>;
  buyBulkAirtime(payload: BuyBulkAirtimePayload): Promise<BuyBulkAirtimeResult>;

  getDataServices(): Promise<unknown>;
  getDataTypes(network: string): Promise<unknown>;
  getDataPlans(networkOrServiceId: string): Promise<unknown>;
  buyData(payload: BuyDataPayload): Promise<unknown>;

  getElectricityServices(): Promise<unknown>;
  verifyElectricity(payload: VerifyElectricityPayload): Promise<unknown>;
  buyElectricity(payload: BuyElectricityPayload): Promise<unknown>;

  getCableServices(serviceType?: string): Promise<unknown>;
  getCableProviders(): Promise<unknown>;
  getCablePlans(provider: string): Promise<unknown>;
  verifyCableTv(payload: VerifyCableTvPayload): Promise<unknown>;
  buyCableTv(payload: BuyCableTvPayload): Promise<unknown>;

  getEducationServices(): Promise<unknown>;
  getEducationPrice(payload: GetEducationPricePayload): Promise<unknown>;
  buyEducation(payload: BuyEducationPayload): Promise<unknown>;

  /** Optional. Used to confirm a buy after the provider accepts the request. */
  queryPurchaseStatus?(requestId: string): Promise<unknown | null>;
}
