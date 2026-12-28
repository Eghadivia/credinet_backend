/**
 * How a customer pays for a utility purchase (airtime, data, …).
 * Switch with env PURCHASE_PAYMENT_METHOD=wallet|flutterwave
 *
 * Wallet ledger is CrediNet-owned. Flutterwave is a card/checkout collector.
 * VTUGate virtual accounts are a *funding* channel for the wallet, not a
 * purchase collector.
 */
export type PurchasePaymentMethod = 'wallet' | 'flutterwave';

export function getPurchasePaymentMethod(): PurchasePaymentMethod {
  const raw = String(process.env.PURCHASE_PAYMENT_METHOD || 'wallet')
    .trim()
    .toLowerCase();
  return raw === 'flutterwave' ? 'flutterwave' : 'wallet';
}

export type CollectPurchasePaymentInput = {
  userId: string;
  email: string;
  name?: string;
  phone?: string;
  amount: number;
  reference: string;
  redirectUrl?: string;
};

export type CollectPurchasePaymentResult =
  | { mode: 'wallet'; reference: string }
  | {
      mode: 'redirect';
      reference: string;
      authorization_url: string;
      paymentUrl: string;
    };
