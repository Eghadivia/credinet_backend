import {
  classifyVtuGateOutcome,
  extractElectricitySettlement,
  isVtuGatePurchaseFailure,
  isVtuGateStatusLookupError,
  toTopupboxPurchaseStatus,
} from './vtugate-response.util';

describe('VTUGate purchase status', () => {
  const lookupError = {
    status: false,
    message: 'Provide transaction_id or external_reference',
  };

  const successfulBuy = {
    status: true,
    message: 'Transaction successful',
    data: {
      transaction_id: 'vtg_123',
      provider_status: true,
    },
  };

  it('does not treat a status-lookup error as a failed purchase', () => {
    expect(isVtuGateStatusLookupError(lookupError)).toBe(true);
    expect(isVtuGatePurchaseFailure(lookupError)).toBe(false);
    expect(toTopupboxPurchaseStatus(lookupError).status).toBe('3000');
  });

  it('keeps an explicit provider failure as failed', () => {
    const failed = {
      status: false,
      message: 'Transaction failed',
      data: { provider_status: false },
    };
    expect(isVtuGatePurchaseFailure(failed)).toBe(true);
    expect(toTopupboxPurchaseStatus(failed).status).toBe('FAILED');
  });

  it('maps a delivered cable purchase to success', () => {
    expect(toTopupboxPurchaseStatus(successfulBuy).status).toBe('2000');
    expect(classifyVtuGateOutcome(successfulBuy)).toBe('success');
  });

  it('shows an initial VTUGate success immediately', () => {
    expect(
      classifyVtuGateOutcome({
        status: true,
        message: 'Transaction successful',
      }),
    ).toBe('success');
  });

  it('keeps an explicit processing reply pending', () => {
    expect(
      classifyVtuGateOutcome({
        status: true,
        message: 'Transaction processing',
        data: { transaction_status: 'processing' },
      }),
    ).toBe('pending');
  });

  it('treats a later provider failure as failed', () => {
    expect(
      classifyVtuGateOutcome({
        status: false,
        message: 'Transaction failed',
        data: { provider_status: false },
      }),
    ).toBe('failed');
  });

  it('treats a status lookup error as pending for every service', () => {
    expect(classifyVtuGateOutcome(lookupError)).toBe('pending');
  });

  it('extracts both token and units from buy electricity response', () => {
    const buyElectricityResponse = {
      status: true,
      message: 'Electricity purchase was successful',
      data: {
        provider_status: true,
        description: 'ibedc prepaid electricity purchase',
        token: '1234-3456-2345-3455',
        units: '61.2kwH',
        payment_used_for: null,
        debt_amount: null,
        debt_before: null,
        debt_remaining: null,
        customer_name: 'JOHN DOE',
        customer_address: '15 ALLEN AVENUE, IKEJA, LAGOS',
        disco: 'ibedc',
        provider_message: 'Purchase successful',
        provider_name: 'vtugate',
        external_reference: 'ELEC321XYZ',
        commission_type: 'flat',
        commission_percentage: 50,
        commission_amount: 50,
        transaction_id: 45234,
      },
    };

    const settlement = extractElectricitySettlement(buyElectricityResponse, 5000);
    expect(settlement).toEqual({
      units: '61.2 kWh',
      token: '1234-3456-2345-3455',
      paymentUsedFor: null,
      isDebtPayment: false,
      debtBefore: null,
      debtRemaining: null,
      customerName: 'JOHN DOE',
      customerAddress: '15 ALLEN AVENUE, IKEJA, LAGOS',
      message: 'Electricity purchase was successful',
    });
  });
});
