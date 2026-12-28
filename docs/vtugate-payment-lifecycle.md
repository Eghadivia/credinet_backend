# CrediNet payment lifecycle (wallet + retained Flutterwave)

Customers **fund a CrediNet wallet** (bank transfer to a virtual account). Purchases debit that wallet, then the active utility provider (VTUGate or TopupBox) delivers the product. Failed deliveries are **credited back to the wallet**.

Flutterwave is **not deleted**. `src/paystack/` still implements Flutterwave v3. Airtime/data checkout via Flutterwave is commented and gated by `PURCHASE_PAYMENT_METHOD` (default `wallet`). See `docs/wallet-funding.md`.

There are two independent outcomes:

1. **Wallet** — funded, insufficient, or refunded
2. **VTU delivery** — success, pending/retry, or failed (then wallet refund)

Primary code:

- `credinet/src/wallet/` — KYC, funding channel, ledger, inbound webhook
- `credinet/src/wallet/funding/` — provider-independent funding channel
- `credinet/src/payments/purchase-payment.collector.ts` — wallet vs Flutterwave purchase
- `credinet/src/paystack/` — Flutterwave v3 (PaystackService name unchanged)
- `credinet/docs/wallet-funding.md` — production Add Funds + confirmation
- `credinet/src/payments/fulfillment.service.ts` — debit already done; buy*; refund to wallet
- `credinet/docs/vtugate-resale-price.md` — data/cable/education pricing: `amount` vs `resale_price`
- `credinet/src/payments/payments.service.ts` — retry cron, expire unpaid pending
- `credinetfrontend/src/features/wallet/wallet-page.tsx` — Fund Wallet UI
- `credinetfrontend/src/features/payment-success/payment-success.tsx` — fulfillment polling

---

## 1. End-to-end flow

```
User registers (no BVN)
        ↓
Fund Wallet → enter BVN once → POST /wallet/kyc
        ↓
VTUGate POST /api/v1/customers/virtual-account
        ↓
User transfers to PaymentPoint / Payvessel account
        ↓
VTUGate POST /payments/vtugate-webhook  event customer.wallet.funded
        ↓
CrediNet credits local wallet (net amount, unique data.ref)
        ↓
User buys airtime / data / electricity / cable / education
        ↓
Debit wallet → Transaction PAID / PROCESSING → provider buy*
        ↓
SUCCESS, RETRY, or wallet refund (REFUNDED)
```

Fulfillment (`processTransactionFulfillment`) is **idempotent** for:

`SUCCESS` | `REFUNDED` | `FAILED` | `EXPIRED` | `CANCELLED` | `PROCESSING`

`RETRY` is retried by cron.

---

## 2. Transaction statuses

| Status | Meaning |
| --- | --- |
| `PENDING` / `INITIATED` | Created; wallet not debited (or debit failed) |
| `PROCESSING` | Wallet debited; VTU buy in progress |
| `SUCCESS` | Product delivered |
| `RETRY` | Provider pending (`3000`); cron retries |
| `FAILED` | Delivery failed with no customer-visible refund (e.g. merchant insufficient funds, credited quietly) |
| `REFUND_PENDING` | Wallet credit in progress |
| `REFUNDED` | Amount returned to wallet |
| `CANCELLED` | Unpaid pending abandoned |
| `EXPIRED` | Unpaid pending older than 60 minutes |

`paymentStatus` is `PENDING` or `PAID` (wallet debit, not VTU).

---

## 3. Successful purchase

1. Debit wallet atomically (`balance >= amount`).
2. Set `paymentStatus = PAID`, `status = PROCESSING`.
3. Call active provider `buy*`. Data, cable, and education on VTUGate send `amount` (base price) and `resale_price` (customer price); see `vtugate-resale-price.md`.
4. Map VTUGate/TopupBox result: `2000` → SUCCESS, `3000` → RETRY, else refund wallet.

Frontend goes to `/payment-success?reference=` and polls `GET /transactions/by-reference/:ref`.

---

## 4. Insufficient funds / no KYC

- No virtual account / BVN → `400` `WALLET_KYC_REQUIRED` → UI opens Fund Wallet
- Balance too low → `400` `WALLET_INSUFFICIENT` → Fund Wallet

No VTU buy. No debit.

---

## 5. VTU failed after wallet debit

`attemptRefund` credits the wallet and sets `REFUNDED`.

Bulk airtime: failed slice credited; insufficient **provider** wallet is credited **quietly** and rows stay `FAILED` (no refund label in UI).

---

## 6. Funding webhook

`POST /payments/vtugate-webhook`

- Raw JSON body
- HMAC-SHA256 of raw bytes with `VTUGATE_API_KEY`
- Header `X-VTUGate-Signature`
- `customer.wallet.funded`: `data.external_ref` (user id), `data.amount` (net after fee), `data.ref` (idempotency key)
- `customer.wallet.created` (legacy): ignore for credits

Set webhook URL: `POST /api/v1/webhook-url/set` on boot when `PUBLIC_API_URL` is `https://...`

Reconcile: cron reads `/api/v1/customers/funding-history` and credits missing refs.

---

## 7. Who triggers what

| Trigger | Success | Unpaid / KYC | VTU fail after debit |
| --- | --- | --- | --- |
| Purchase API | Debit + fulfill | 400 to Fund Wallet | wallet refund |
| VTUGate webhook | Credit wallet | — | — |
| `GET /payments/verify/:ref` | Read-only status | — | — |
| History list | — | unpaid pending > 10s → CANCELLED | — |
| Cron 5 min | retry `RETRY` | unpaid 60m → EXPIRED | — |
