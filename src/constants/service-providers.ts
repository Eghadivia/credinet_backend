import { ServiceType } from '@prisma/client';

export const SERVICE_PROVIDERS: Record<ServiceType, string[]> = {
  AIRTIME: ['mtn', 'airtel', 'glo', '9mobile'],
  DATA: ['mtn', 'airtel', 'glo', '9mobile'],
  CABLE: ['dstv', 'gotv', 'startimes'],
  ELECTRICITY: [],
  EDUCATION: ['nabteb', 'neco', 'waec', 'waec_registration'],
};
