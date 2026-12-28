# Payment environments (DEV and LIVE)

A deposit made in DEV must only affect DEV, and a deposit made in LIVE must
only affect LIVE. This file explains what the code enforces and what has to be
set up on the VTUGate side.

## What VTUGate gives us

Checked against https://vtugate.com/docs, the live API, and this codebase:

| Capability | Status |
|---|---|
| Separate merchant accounts | Yes. Each account has its own API key, wallet, customers, virtual accounts, funding history and webhook URL. |
| Test API key | Yes, but the docs say it covers buy, bulk, status, history and gift cards. Virtual accounts and funding webhooks are not documented as covered. Do not rely on it for wallet funding. |
| Webhook URLs per merchant | One. `POST /api/v1/webhook-url/set` replaces the previous URL. |
| Customers per BVN per merchant | One. A second request with the same BVN is refused ("won't issue a second"). |
| Merchant identity | `POST /api/v1/accountdetails` returns `business_name` and `email`. We use the email to tell LIVE from DEV. |
| Funding webhook fields | `external_ref`, `amount`, `ref_no`, `date`. No receiving account number and no merchant id. The signature is HMAC-SHA256 of the raw body, keyed with the API key (header `x-vtugate-signature`). |
| Funding history fields | `external_ref`, `amount`, `ref_no`, `date` (UTC), `status`. No account number, no filtering. |

### Why one shared merchant cannot be isolated

If DEV and LIVE use the same merchant:
- They share one customer per BVN, so the same person gets the **same
  virtual account** in both environments. A deposit to that account cannot be
  attributed to DEV or LIVE.
- They share one webhook URL. Whichever server registers last receives every
  deposit.
- They read the same funding history.

No code change can tell those deposits apart. **The fix requires a separate
VTUGate merchant account for DEV.** Until that exists, the code keeps DEV
funding switched off.

## What the code enforces

1. **Explicit environment.** `PAYMENT_ENVIRONMENT` must be `development` or
   `production`. It is never derived from `NODE_ENV`.
2. **Merchant check at startup.** The server reads the merchant email behind
   `VTUGATE_API_KEY` and compares it with `VTUGATE_PRODUCTION_MERCHANT_EMAIL`.
   - production: the email must match.
   - development: the email must NOT match.

   On any mismatch, funding is disabled. That means no virtual accounts are
   issued, nothing is credited, the webhook is not registered, reconciliation
   is off, and funding webhooks (`customer.wallet.funded`) return 503 so
   VTUGate retries. Purchase status webhooks, purchases, the 5-minute purchase
   status job, retries and refunds are not affected. The log shows the environment, the merchant email and a key
   fingerprint (never the key).
3. **Environment-tagged customers.** New VTUGate customers use
   `external_ref = live_<userId>` or `dev_<userId>`. A deposit for the other
   environment's prefix is recorded as FOREIGN and never credited.
4. **Ownership before credit.** A deposit is credited only if all of these hold:
   - a wallet in this database owns the `external_ref`,
   - this environment created that customer (prefix, or legacy ref equal to the
     user id), or an admin verified it,
   - the deposit is dated after the wallet was linked,
   - the receiving account matches, when the provider sends one.

   Anything else is QUARANTINED for an admin to review.
5. **Permanent idempotency.** `FundingEvent` has a unique key on
   (provider, providerRef) and no foreign keys, so rows survive user deletion.
   The reservation, the balance change and the ledger row happen in one
   database transaction. Webhook retries, reconciliation re-runs and
   concurrent deliveries are no-ops.
6. **Reconciliation only compares.** A reference missing from this database is
   not assumed to be ours. It goes through the same ownership checks.
7. **No orphan reclaim.** Wallet linking no longer hands a user an unrelated,
   unclaimed VTUGate customer.
8. **Webhook URL is not stolen.** A server only re-registers the webhook URL
   when `VTUGATE_WEBHOOK_AUTO_REGISTER=true`.
9. **Auditable reversals.** A `DEBIT_FUND_REVERSAL` row links to the original
   credit through a unique `reversesLedgerId`, so one credit can only be
   reversed once. The original rows are never edited or deleted.

## Configuration

### LIVE (`api.credinet.net`)

```
PAYMENT_ENVIRONMENT=production
VTUGATE_API_KEY=<live merchant key>
VTUGATE_PRODUCTION_MERCHANT_EMAIL=oscar.eghadivia@credinet.net
VTUGATE_WEBHOOK_AUTO_REGISTER=true        # LIVE owns the live merchant webhook
WALLET_FUNDING_RECONCILE_ENABLED=true     # default in production
PUBLIC_API_URL=https://api.credinet.net
```

### DEV

```
PAYMENT_ENVIRONMENT=development
VTUGATE_API_KEY=<DEV merchant key - a separate VTUGate account>
VTUGATE_PRODUCTION_MERCHANT_EMAIL=oscar.eghadivia@credinet.net
VTUGATE_WEBHOOK_AUTO_REGISTER=true        # safe: it is the DEV merchant's webhook
WALLET_FUNDING_RECONCILE_ENABLED=true     # optional; defaults to false in development
PUBLIC_API_URL=https://<dev tunnel or dev host>
```

If DEV still has the live key, funding stays disabled there. That is intended.

### VTUGate account requirements

1. Create a second VTUGate merchant account for DEV, with a different email
   from the production merchant. Complete its KYC, generate an API key, and
   put that key in the DEV `.env` only.
2. Keep the live key out of every non-production `.env`, CI secret and shared
   document.
3. Set each merchant's webhook to its own server. Do this by starting the
   server once with `VTUGATE_WEBHOOK_AUTO_REGISTER=true`, or from the VTUGate
   dashboard.
4. The same person and BVN can then have one customer in each merchant, with
   different virtual account numbers.

DEV purchases (airtime, data, and so on) also spend the merchant wallet behind
`VTUGATE_API_KEY`. With the live key, DEV testing spends real LIVE money.

## Admin endpoints

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/admin/wallet/funding-environment` | operational | Environment, merchant email, key fingerprint, problems |
| GET | `/admin/wallet/funding-events?status=QUARANTINED` | operational | Permanent funding log |
| GET | `/admin/users/:id/wallet-ledger` | operational | Full wallet history, including reversals |
| POST | `/admin/wallet/funding-events/:id/release` | SUPER_ADMIN | Credit one quarantined deposit after review |
| POST | `/admin/wallets/:walletId/verify-funding-ownership` | SUPER_ADMIN | Trust a recovered customer for future deposits |
| POST | `/admin/wallet/funding-reversals` | SUPER_ADMIN | Reverse one incorrect credit |

## Deployment

1. Back up the LIVE database (`pg_dump`).
2. Set the LIVE variables above **before** starting the new build. Without
   them, LIVE funding is disabled (safe, but deposits wait).
3. Deploy and run `npx prisma migrate deploy`. Never `migrate dev` or
   `db push`: the DEV database has migration
   `20261020130000_vtugate_commission_wallet` (commission tables) applied but
   missing from `prisma/migrations`, and those commands would try to drop
   those tables. Restore that migration folder from whoever created it. The migration only adds
   tables and columns. It backfills `FundingEvent` from existing credits and
   marks wallets whose ref differs from the user id as `RECOVERED`.
4. Check the startup log for `[FUNDING] enabled | environment=production`.
5. Check `GET /admin/wallet/funding-environment`.
6. Make a small real deposit on a fresh LIVE account and confirm one credit
   and one `FundingEvent` row with status `CREDITED`.
7. Deploy DEV with its own variables. It logs `[FUNDING] DISABLED` until the
   DEV merchant key is in place.

## Rollback

- Code: redeploy the previous build. The new columns and table are additive,
  and the old code ignores them.
- Data: reversal rows are ordinary ledger rows. To undo one, post a
  compensating credit. Do not delete rows. Restore from the backup only as a
  last resort.
- Do not roll back the migration on LIVE once reversals exist. The old
  `WalletLedgerType` enum lacks `DEBIT_FUND_REVERSAL`.
