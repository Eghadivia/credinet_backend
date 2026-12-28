import { pickNumber, pickString } from 'src/integrations/vtugate-response.util';
import type { IssuedFundingAccount } from './wallet-funding.types';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export type ParsedFundingFee = {
  feeType?: string;
  feeFlat?: number;
  feePercent?: number;
};

function parseLooseNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value.replace(/[%₦NGN,\s]/gi, ''));
    if (Number.isFinite(n)) {
      return n;
    }
  }
  return undefined;
}

/**
 * Live VTUGate fee object, e.g. { type: "flat", flat: 20 } or
 * { type: "percent", percent: 0.55 }. No hardcoded provider amounts.
 */
export function parseFundingFee(
  row: Record<string, unknown>,
): ParsedFundingFee {
  const fee = asRecord(row.fee ?? row.platform_fee ?? row.charges);
  const type = (
    pickString(fee, ['type']) ||
    pickString(row, ['feeType', 'fee_type']) ||
    ''
  )
    .trim()
    .toLowerCase();

  let feeFlat =
    parseLooseNumber(fee.flat) ??
    pickNumber(row, ['feeFlat', 'fee_flat']) ??
    (typeof row.fee === 'number' ? row.fee : undefined);

  let feePercent =
    parseLooseNumber(fee.percent) ??
    parseLooseNumber(fee.percentage) ??
    parseLooseNumber(fee.rate) ??
    parseLooseNumber(fee.pct) ??
    pickNumber(row, ['feePercent', 'fee_percent']) ??
    undefined;

  if (
    feePercent == null &&
    (type === 'percent' || type === 'percentage' || type === 'pct')
  ) {
    feePercent =
      parseLooseNumber(fee.value) ?? parseLooseNumber(fee.amount) ?? undefined;
  }

  if (feeFlat == null && (type === 'flat' || type === 'fixed')) {
    feeFlat =
      parseLooseNumber(fee.value) ??
      parseLooseNumber(fee.amount) ??
      parseLooseNumber(fee.fee) ??
      undefined;
  }

  return {
    feeType:
      type ||
      (feePercent != null ? 'percent' : feeFlat != null ? 'flat' : undefined),
    feeFlat,
    feePercent,
  };
}

export function parseVirtualAccounts(raw: unknown): IssuedFundingAccount[] {
  const collected: unknown[] = [];

  const visit = (value: unknown, depth = 0) => {
    if (depth > 5 || value == null) {
      return;
    }
    if (Array.isArray(value)) {
      if (
        value.some(
          (item) =>
            item &&
            typeof item === 'object' &&
            ('acct_num' in (item as object) ||
              'acctNum' in (item as object) ||
              'account_number' in (item as object)),
        )
      ) {
        collected.push(...value);
        return;
      }
      for (const item of value) {
        visit(item, depth + 1);
      }
      return;
    }
    if (typeof value !== 'object') {
      return;
    }
    const rec = value as Record<string, unknown>;
    const parentFee = rec.fee ?? rec.platform_fee ?? rec.charges;
    if (Array.isArray(rec.accounts)) {
      collected.push(
        ...rec.accounts.map((item) => {
          const row = asRecord(item);
          if (row.fee == null && parentFee != null) {
            return { ...row, fee: parentFee };
          }
          return item;
        }),
      );
    }
    if (rec.data !== undefined) {
      visit(rec.data, depth + 1);
    }
  };

  visit(raw);

  return collected
    .map((item) => {
      const row = asRecord(item);
      const fee = parseFundingFee(row);
      return {
        provider: pickString(row, ['provider']) || '',
        bankName: pickString(row, ['bank_name', 'bankName']) || '',
        acctNum:
          pickString(row, ['acct_num', 'acctNum', 'account_number']) || '',
        acctName:
          pickString(row, ['acct_name', 'acctName', 'account_name']) || '',
        status: pickString(row, ['status']) || '',
        feeType: fee.feeType,
        feeFlat: fee.feeFlat,
        feePercent: fee.feePercent,
      };
    })
    .filter((a) => a.acctNum);
}

export function mergeLiveAccountFees(
  stored: IssuedFundingAccount[],
  live: IssuedFundingAccount[],
): IssuedFundingAccount[] {
  return stored.map((account) => {
    const match = live.find((row) => row.acctNum === account.acctNum);
    if (!match) {
      return account;
    }
    const hasLiveFee = match.feeFlat != null || match.feePercent != null;
    if (!hasLiveFee) {
      return {
        ...account,
        provider: match.provider || account.provider,
        bankName: match.bankName || account.bankName,
        acctName: match.acctName || account.acctName,
        status: match.status || account.status,
      };
    }
    return {
      ...account,
      provider: match.provider || account.provider,
      bankName: match.bankName || account.bankName,
      acctName: match.acctName || account.acctName,
      status: match.status || account.status,
      feeType: match.feeType,
      feeFlat: match.feeFlat,
      feePercent: match.feePercent,
    };
  });
}
