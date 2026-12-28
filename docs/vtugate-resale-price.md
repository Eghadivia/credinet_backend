# VTUGate `resale_price` (data, cable TV, education)

CrediNet sends VTUGate two prices for each data, cable TV, and education purchase:

| Field | Meaning |
| --- | --- |
| `amount` | The provider/base price: VTUGate's catalog `price` for the plan. Never marked up. |
| `resale_price` | The final price CrediNet charges the customer. |

VTUGate has confirmed that `resale_price` **may be greater than `face_value`**. CrediNet never caps `resale_price` at `face_value`.

Airtime and electricity are unchanged. They send only `amount` and never `resale_price`.

Code:

- `src/pricing/pricing-markup.util.ts` — `computeResaleCustomerPrice` (the pricing rule) and catalog pricing
- `src/pricing/vtugate-sale-pricing.ts` — `quoteResalePurchase`, `findCatalogPlan`, `vtugatePurchaseAmounts`, `storedResaleSnapshot`
- `src/pricing/pricing-markup.service.ts` — `applyToCatalog`, `confirmResaleCharge`
- `src/data/data.service.ts`, `src/cable/cable.service.ts`, `src/education/education.service.ts` — checkout pricing
- `src/payments/fulfillment.service.ts` — `chargeQuote` (reads the stored base price)
- `src/integrations/vtugate.provider.ts` — `buyData`, `buyCableTv`, `buyEducation`

---

## 1. Customer price

The markup is the admin-configured percentage for the service and provider (`PricingMarkup`).

```text
if markupPercentage > 0:
    customerPrice = basePrice + (basePrice * markupPercentage / 100)
else:
    customerPrice = faceValue        (basePrice if the catalog has no face_value)

amount       = basePrice
resale_price = customerPrice
```

Every amount is rounded to two decimals (kobo).

| Base price | Face value | Markup | Customer price | `amount` | `resale_price` |
| --- | --- | --- | --- | --- | --- |
| 678 | 700 | 0% | 700 | 678 | 700 |
| 678 | 700 | 3.5% | 701.73 (678 + 23.73) | 678 | 701.73 |

With 3.5% markup the resale price (701.73) is above the face value (700). That is expected and supported.

**Education quantity.** Education pins are priced per unit, then multiplied by quantity. This keeps the total equal to what the checkout page shows (unit price × quantity).

```text
3 × WAEC at 678 (face 700), 3.5% markup
amount       = 678 × 3     = 2034
resale_price = 701.73 × 3  = 2105.19
```

---

## 2. Request payloads

`POST /api/v1/buydata`

```text
service_id=1
phone_number=08031234567
plan_code=mtn-1gb
amount=678
resale_price=701.73
external_reference=tx_1730000000000
```

`POST /api/v1/buycabletv`

```text
service_id=20
phone=08031234567
smartcard_number=1234567890
plan_code=dstv-yanga
plan_name=dstv-yanga
amount=678
resale_price=701.73
external_reference=tx_1730000000000
```

`POST /api/v1/buyeducation`

```text
service_id=136
phone=08031234567
quantity=1
product_code=waec_pin
amount=678
resale_price=701.73
external_reference=edu_1730000000000
```

Bodies are sent as `application/x-www-form-urlencoded`, like every other VTUGate call.

Education now sends `amount` as well as `resale_price`. It used to send only `resale_price`.

---

## 3. Customer pricing and transactions

One number is used everywhere: the customer price.

1. **Catalog.** `GET` data plans, cable plans, and education price return `price` / `finalPrice` = customer price and `basePrice` = VTUGate price. The 0% → face value rule applies here, so the customer sees the price they will pay.
2. **Checkout.** When VTUGate is the active provider, `create()` looks up the plan on the server again (cable also checks the smartcard validate response), quotes it, and compares the quote with the `amount` the client sent:
   - Not found → `400 Could not confirm the current price for this plan.`
   - Different (by more than half a kobo) → `400 The price for this plan has changed.`
   - Markup is never applied to the client amount, so it can't be applied twice.
3. **Transaction row.** Stored when the transaction is created:
   - `amount` = customer price (wallet debit, receipts, refunds)
   - `providerAmount` = base price (VTUGate `amount`)
   - `faceValue` = catalog face value (× quantity)
   - `markupPercent` = markup used for this quote
4. **Payment.** The wallet debit (or Flutterwave checkout) uses `amount`.
5. **Fulfillment.** `chargeQuote` reads `providerAmount` from the row instead of reversing the markup from `amount`. Reversing is wrong at 0% markup, because the customer paid the face value. Retries, Flutterwave webhooks, late VTUGate status updates, and admin status overrides all use the same stored values.

Rows created before this change have no `providerAmount` at checkout. They keep the old behaviour, reversing the markup from `amount`.

With TopupBox as the active provider nothing changes: the client amount is used, and no `resale_price` is sent.

The transaction lifecycle, payment verification, failure handling, and refunds are unchanged. A failed buy refunds the full customer `amount` to the wallet and clears `profitAmount` and `providerCommission`. See `vtugate-payment-lifecycle.md`.

---

## 4. Commission and profit

What CrediNet records on success (`reconcileVtugateSale`):

| Field | Value |
| --- | --- |
| `profitAmount` | customer price − net VTUGate debit |
| `providerAmount` | net VTUGate debit (the buy response `amount`, or the base price if the response has none) |
| `providerCommission` | VTUGate's `commission_amount` from the buy/status response, exactly as reported |

Rules that do not change:

- Commission is read only from `commission_amount`. It is never worked out from `face_value − price` or from the markup.
- The first recorded commission wins. A repeated webhook or status check does not add it again (`mergeProviderCommission`).
- If VTUGate reports a gross face-value debit together with a commission equal to the face-value spread, the spread is taken out of the debit once. It is not counted as CrediNet profit too.
- Commission is stored next to profit and never added to it.

Example (3.5% markup, VTUGate debits 678): `profitAmount` = 701.73 − 678 = 23.73. With 0% markup: 700 − 678 = 22.

### Limitations

- CrediNet has not verified how VTUGate reports `commission_amount` when `resale_price` is above `face_value`, or where the markup is credited (main wallet, commission wallet, or not at all). The code makes no assumption either way: it records whatever `commission_amount` VTUGate returns. Check this against a live/sandbox response before relying on commission totals.
- Education previously omitted `amount` on purpose. Confirm in the VTUGate sandbox that `buyeducation` accepts `amount` (base total) alongside `resale_price`.
