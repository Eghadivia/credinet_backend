# CrediNet wallet funding (production vs test)

This is the source of truth for **how a user adds Naira to their CrediNet wallet**. Purchases (airtime, data, electricity, cable, education) **debit this ledger**. They do not call VTUGate or Flutterwave as the payment method unless you switch collectors.

## Architecture (provider-independent)

| Layer | Role | Code |
| --- | --- | --- |
| CrediNet ledger | Balance + `WalletLedger` rows | `src/wallet/wallet.service.ts` `applyFundingEvent` / `debitPurchase` |
| Funding channel | How money **enters** the ledger | `WalletFundingChannel` in `src/wallet/funding/` |
| Purchase collector | How a utility bill is **paid** | `PURCHASE_PAYMENT_METHOD` + `PurchasePaymentCollector` |
| Utility delivery | buy* after payment | `FulfillmentService` + VTUGate/TopupBox |

Current funding channel: **VTUGate virtual accounts** (`VtuGateVirtualAccountChannel`). Swap the `WALLET_FUNDING_CHANNEL` provider later (Flutterwave VA, another bank) **without** changing debit/refund.

Current purchase collector: **wallet**. Flutterwave checkout remains in `src/paystack/` (`PaystackService` is Flutterwave v3). Airtime/data original `initializePayment` calls are **commented** in those services. Re-enable purchases via Flutterwave with:

```
PURCHASE_PAYMENT_METHOD=flutterwave
```

plus valid `FLW_*` keys. Webhook: `POST /payments/webhook` (`verif-hash` = `FLW_WEBHOOK_SECRET`), then `PaystackService.verifyPayment`, then fulfillment. Raw body parser is registered in `main.ts`.

VTUGate is **not** the airtime/data payment method. Merchant `buy*` still uses the **business** VTUGate/TopupBox float after the customer wallet is debited.

---

## Production: what happens when the user clicks Add Funds

There is **no card form and no “Add test funds”** on production.

1. User opens **Fund Wallet** (`/wallet`).
2. If they have no virtual account: they submit **BVN + Nigerian phone** (`POST /wallet/kyc`).
3. CrediNet asks the **funding channel** to issue account numbers (PalmPay / 9Payment / etc.).
4. UI shows **Add funds — transfer to any of these accounts**.
5. User pays from their **bank app** (NIP transfer) to that account name/number.
6. The bank/VA provider notifies the funding channel; VTUGate POSTs  
   `POST {PUBLIC_API_URL}/payments/vtugate-webhook`  
   event `customer.wallet.funded`.
7. CrediNet verifies **HMAC-SHA256** of the **raw JSON body** with `VTUGATE_API_KEY`, header `X-VTUGate-Signature`.
8. **Wallet is credited here:** `WalletService.applyFundingEvent`  
   - finds wallet by `data.external_ref`  
   - increments `Wallet.balance`  
   - inserts `WalletLedger` type **`CREDIT_FUND`**  
   - idempotent on `data.ref` (`vtugateEventRef` unique)
9. Amount credited is the **net** amount in the webhook (`data.amount`), after the virtual-account platform fee. Fund Wallet loads each account’s live VTUGate `fee` (flat ₦ or %) and computes the deducted amount from **Amount you will transfer**. No hardcoded fee table.
10. User buys airtime/data: `PurchasePaymentCollector` **debits** the ledger, then fulfillment runs `buy*`.

**Live server requirements**

- `NODE_ENV=production` (or `APP_ENV=production`) so test funding cannot enable.
- `ALLOW_WALLET_SIMULATE` must **not** be `true` (and is ignored in production even if set).
- `PUBLIC_API_URL` must be the **public HTTPS API origin** (e.g. `https://api.credinet.net`) so VTUGate can reach the webhook. On boot, CrediNet registers  
  `{PUBLIC_API_URL}/payments/vtugate-webhook`.
- If the webhook is missed, a cron reconciles VTUGate `funding-history` and credits missing `ref`s the same way (`CREDIT_FUND`).

---

## Local / staging: Add test funds

`GET /wallet` returns `simulateEnabled: true` only when **all** of:

- `ALLOW_WALLET_SIMULATE=true`
- not production (`NODE_ENV` / `APP_ENV`)
- `PUBLIC_API_URL` is **not** `api.credinet.net`

Then `POST /wallet/simulate-funding` credits `CREDIT_FUND` with note `Local test credit`. The Fund Wallet page shows **Add test funds** only if `simulateEnabled` is true.

Staging: set `APP_ENV=staging`, `ALLOW_WALLET_SIMULATE=true`, and do **not** use the production API hostname if you want the test button.

---

## Payment confirmation (funding vs purchase)

**Funding (wallet top-up)**  
Confirmed by signed inbound webhook (or funding-history reconcile), **not** by the user clicking a button after transfer.

**Purchase (airtime/data with wallet)**  
Confirmed when debit succeeds (`paymentStatus=PAID`) and fulfillment completes. `GET /payments/verify/:reference` is **local** status (no Flutterwave call in wallet mode).

**Purchase (Flutterwave, if re-enabled)**  
Confirmed by `POST /payments/webhook` + `verifyPayment` (gateway status `successful`).
