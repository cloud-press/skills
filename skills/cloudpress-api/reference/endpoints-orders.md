# Orders, Carts & Mailspace

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Orders

**Base route:** `/api/orders` — **requires `X-Auth-Account`**. Index/show scope `billing:read`; **create/update/destroy are OAuth-blocked** (session/API-key only). Ordering flows through the cart/billing system with no Stripe checkout redirect. Each order is paid in one of three **payment lanes** — charged up front to the paying account's saved card, billed later on an invoice (**post-pay**), or invoiced for payment by **bank transfer**. CloudPress decides the lane **per order**; the request cannot choose it and a client should not try to predict it. Read the response's `payment` block (and `billing`, when present) to learn which lane the order took — see [Payment lanes and refusal codes](#payment-lanes-and-refusal-codes).

#### GET /api/orders — list account orders
```json
{ "orders": [ { "id": "<uuid>", "status": "completed", "created_at": "...", "updated_at": "...", "location": "pdx", "failure_reason": null, "account": { "id": "<guid>", "name": "Acme" } } ] }
```
`location` is the order's location `short_name`, or **`null`** for orders with no location (e.g. domain-registration orders) — both index and show now render `location: null` rather than erroring. `failure_reason` is always emitted, on index and show alike — see [Why a domain order failed](#why-a-domain-order-failed).

#### GET /api/orders/:id — view order
```json
{
  "order": { "id": "<uuid>", "status": "completed", "created_at": "...", "updated_at": "...", "location": "pdx", "failure_reason": null },
  "tasks": [ { "id": 123, "status": "OK" } ],
  "site": { "id": "<guid>", "name": "my-site", "domain": "my-site.example.com", "variant": "vanilla", "location": "pdx",
    "ssh_data": { "ipaddr": "192.0.2.10", "username": "user", "password": "...", "port": "22" } },
  "subscription": { "id": "<guid>", "status": "active", "bucket_type": "...", "bucket_year": 2026, "bucket_month": 6, "stripe_id": "..." },
  "domain": { "name": "example.com", "action": "register", "registration": null, "provisioning_status": "processing" },
  "payment": { "mode": "upfront", "status": "succeeded", "method_type": "card", "hosted_invoice_url": null,
    "amount_charged_cents": 1000, "credit_applied_cents": 0, "first_term_credit_cents": 0 },
  "account": { "id": "<guid>", "name": "Acme", "...": "full account object" },
  "user": { "id": "<guid>", "email": "jane@example.com", "...": "full user object" }
}
```

- `site` appears only when the order provisioned a site, and `subscription` only when
  the order has a backing subscription. Inside `site`, `ssh_data` is **`null`** when the
  site has no SFTP credentials — the key is always emitted, so branch on `null`, not on
  the key's absence.
- **`domain`** appears only on domain orders (`POST /api/orders/domain`) and is the block
  a domain-order integrator polls: `{ name, action, registration, provisioning_status }`.
  During the async window — before the registrar call succeeds — `registration` is
  **`null`** and `provisioning_status` carries the order's own status. Once the
  registration exists, `registration` is the full domain-registration object (the same
  shape `GET /api/domain_registrations/:id` returns) and `provisioning_status` is not
  emitted at all. When the order ends `failed`, `order.failure_reason` may say why —
  see [Why a domain order failed](#why-a-domain-order-failed).
- `account` and `user` are the **full** objects here, not the short `{id, name}` /
  `{id, email}` pairs. `account` carries `id`, `name`, `reseller`, `is_trial`,
  `trial_start`, `trial_end`, `nameservers`, `created_at`, `updated_at`,
  `parent_account` and `reseller_billing_plan`; `user` carries `id`, `fname`, `lname`,
  `email`, `account_brand_id`, `locale`, `created_at`, `updated_at`. See
  [`endpoints-accounts.md`](endpoints-accounts.md). (The orders **index** above really
  does use the short `{id, name}` account shape — the two differ.)
- `amount_charged_cents`, `credit_applied_cents` and `first_term_credit_cents` are read
  from the order's invoice record and are **`null`** — not `0` — until that record
  exists, i.e. throughout the async window, and permanently for an order that never
  produced one. `amount_charged_cents` is what the payment method paid;
  `credit_applied_cents` is customer balance the invoice consumed (never negative);
  `first_term_credit_cents` is a first-term resize credit the invoice carries as a
  negative line, tax included, reported as a positive integer (`0` when there is none).
  On a settled invoice `amount_charged_cents + credit_applied_cents == max(invoice total, 0)`;
  the total is already net of the first-term credit.
- `payment.hosted_invoice_url` is **`null`** while a payment of that invoice is already
  processing (e.g. a direct debit settling) — don't offer a second payment.

**`payment` block keys by lane** (`GET /api/orders/:id`):

| Key | Present |
|---|---|
| `mode` | always: `"postpay"` for a post-pay order, `"upfront"` for every other order |
| `status`, `method_type`, `hosted_invoice_url`, `amount_charged_cents`, `credit_applied_cents`, `first_term_credit_cents` | always (values may be `null`) |
| `invoice_date` | **post-pay only** (absent otherwise): the date of the invoice that will bill the order (`YYYY-MM-DD`), then that invoice's own date once it exists |
| `method`, `invoice_id`, `invoice_number`, `amount_due_cents`, `currency`, `due_date`, `instructions` | **bank-transfer orders only** (absent otherwise) — see [bank-transfer fields](#payment-lanes-and-refusal-codes) |

**`payment.status` on this endpoint** is derived per order:

| `payment.status` | When |
|---|---|
| `pending` | the order has not reached a payment state yet; for post-pay, the invoice is open and no payment has been attempted |
| `processing` | a payment is in flight (e.g. a direct debit settling) |
| `succeeded` | the order completed / the invoice is paid |
| `awaiting_authentication` | parked on a 3DS/SCA challenge — send the user to `hosted_invoice_url` |
| `awaiting_bank_transfer` | bank-transfer order whose invoice is open with an amount still owed — pay it using `instructions` |
| `on_next_invoice` | post-pay order not invoiced yet — `invoice_date` says when it will be |
| `failed` | order `failed` or `cancelled` (nothing is owed for it — no instructions, no link); parked awaiting a *new* payment method after a decline; a post-pay invoice whose payment failed or that was voided; or an invoice owed after a direct debit was returned |

- **Post-pay orders:** `credit_applied_cents` is always `null`; once the invoice is paid,
  `amount_charged_cents` is this order's lines only (tax included, net of discounts). A
  `failed` post-pay invoice carries `hosted_invoice_url` to pay it through, unless the
  invoice was voided.
- **Returned direct debit:** for an order that is not `failed`/`cancelled`, when a direct
  debit on its invoice was returned, `payment.status` follows that invoice: `failed`
  with `hosted_invoice_url` set to its payment page while it is owed, `processing` and no
  link while a new payment of it is under way, then the usual rules once it is paid
  (`succeeded`) or voided (no link).

#### Why a domain order failed

`order.failure_reason` (show) and `orders[].failure_reason` (index) is `{ "code", "message" }`
when the order's `status` is `failed` **and** the registrar refused the registration or
transfer for a reason CloudPress explains to customers. In every other case — any order that
has not failed, a non-domain order, a failed order whose reason is not one of the codes below
— it is an explicit **`null`**. Read `status` to tell whether an order failed; a `null`
`failure_reason` says nothing either way. The raw registrar text is never exposed.

```json
"failure_reason": { "code": "invalid_authcode",
  "message": "The authorization code (authcode) is incorrect. Request a new code from your current provider, then place a new transfer order." }
```

| `code` | Meaning |
|---|---|
| `invalid_authcode` | the transfer's authorization code is wrong — get a new one from the current provider and place a new transfer order |
| `transfer_prohibited` | the domain has a transfer lock — have the current provider remove it, then place a new transfer order |
| `invalid_contact` | the registry rejected the domain contact details — correct them and place a new order |
| `already_registered` | **registrations only**: the domain is already registered (a transfer refused the same way gets `null`) |
| `nameserver_not_found` | one of the nameservers does not exist — check them and place a new order |

Handle unknown `code` values. **`message` is localized**: it follows the request's
`Accept-Language` (English by default, Dutch for `nl`). Show it as given; key logic on
`code`.

#### POST /api/orders — create a site
```json
{
  "site": { "name": "my-wordpress-site", "variant": "vanilla", "location": "pdx", "plan": "basic", "term": "monthly" },
  "callback": { "url": "https://your-app.com/webhook", "authorization": "Bearer your-secret" }
}
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `site.name` | String | Yes | |
| `site.variant` | String | Yes | `vanilla` or `extendify` |
| `site.location` | String | Yes | Location `short_name` (e.g. `pdx`) — the `id` field from `/api/about` |
| `site.plan` | String | Yes | Product `short_name` (e.g. `basic`) — the `id` field from `/api/about` |
| `site.term` | String | Yes | `monthly` or `annual` |
| `callback.url` | String | No | Webhook for async completion |
| `callback.authorization` | String | No | `Authorization` value sent to the callback |

> `site.return_url` is still accepted but unused (no Stripe redirect flow).

**Response — always `202 Accepted` (cart envelope):**
```json
{
  "status": "accepted",
  "cart":    { "token": "<cart_token>", "status": "...", "rollup_status": "...",
               "poll_url": "https://my.cloudpress.com/api/carts/<cart_token>" },
  "payment": { "status": "processing", "method_type": "card", "hosted_invoice_url": null },
  "orders":  [ { "id": "<uuid>", "status": "pending",
                 "poll_url": "https://my.cloudpress.com/api/orders/<id>" } ]
}
```

> **`poll_url` is an absolute URL, not a path** — on `cart` and on every entry of
> `orders` alike. Request it as-is; do not join it onto a base URL. (This is the
> canonical statement for the cart envelope wherever it appears — mailspace create and
> resize return the same envelope.)

Poll `cart.poll_url` (or each order's `poll_url`) until orders materialize. A card
charge is made off-session; nothing is charged at checkout on the post-pay and
bank-transfer lanes.

**Envelope `payment` keys.** `status`, `method_type` and `hosted_invoice_url` are always
present. A post-pay cart adds `mode: "postpay"` and `invoice_date` — both **absent**
otherwise (the envelope never says `"upfront"`; only order show does). A bank-transfer
cart adds the [bank-transfer fields](#payment-lanes-and-refusal-codes). The 202 from a
post-pay checkout also carries a top-level **`billing`** object; `GET /api/carts/:token`
never does.

**The envelope's `payment.status` is its own enum** — a cart-level fold, not the
per-order value of `GET /api/orders/:id`:

| `payment.status` | Meaning |
|---|---|
| `processing` | the charge is in flight — the ordinary async case; also the fallback while nothing below applies |
| `awaiting_authentication` | parked for admin recovery: a 3DS/SCA challenge **or** a recoverable decline. `payment.hosted_invoice_url` is populated; send the user there. **Purchases only** — see below. |
| `succeeded` | the cart has checked out (payment finalized, or every order finished with at least one completed), or its bank-transfer invoice is paid |
| `awaiting_bank_transfer` | bank-transfer cart whose invoice is open with an amount still owed |
| `on_next_invoice`, `pending` | post-pay cart: not invoiced yet / invoiced, no payment attempted |
| `failed` | post-pay: an order failed or its invoice's payment failed; bank-transfer: every order of the cart failed or was cancelled (`instructions` and the link are `null`); or a direct debit was returned and the invoice is owed (`hosted_invoice_url` is its payment page) |

`hosted_invoice_url` is **`null`** while a payment of that invoice is already processing.
A cart whose orders all failed or were cancelled on the up-front card lane has no
terminal envelope value — it stays `processing`. Treat `orders[].status` (or
`GET /api/orders/:id`) as the authoritative per-order outcome on every lane, including
non-Stripe (externally billed) plans.

> **`awaiting_authentication` never appears on a resize.** The signal is stamped only on
> the fresh-charge path a *purchase* takes; a resize is billed as a proration against the
> existing subscription, and a proration cart is excluded from that path. So a declined
> or challenged **resize** is still a `202`, but its envelope reports
> **`payment.status: "processing"`** with `payment.hosted_invoice_url` **populated**.
>
> | Operation | Declined/3DS shows as |
> |---|---|
> | `POST /api/orders`, cPanel order, Mailspace purchase, registrant change | `awaiting_authentication` |
> | `PATCH /api/sites/:id` (`plan`), cPanel resize, Mailspace resize | `processing` + non-null `hosted_invoice_url` |
>
> **On any resize, branch on a non-null `hosted_invoice_url`, not on `payment.status`.**

**Pre-flight / validation errors — all `400`, each with a `code`:**

| Code | Meaning |
|---|---|
| `account_cannot_order` | the account may not place orders (`"Account unable to create orders."`) |
| `unknown_variant` | `site.variant` is neither `vanilla` nor `extendify` |
| `unknown_location` | no public location has that `short_name` |
| `unknown_term` | `site.term` is neither `monthly` nor `annual` |
| `unknown_product` | no plan with that `short_name` is available to the account |
| `over_capacity` | that variant has no inventory at that location — retry later |
| `no_price_for_plan` | the plan has no price for the requested term |
| `no_default_payment_method` | the billing account is not chargeable off-session (needs a Stripe customer, a saved default payment method, and a complete billing contact). The body also carries a `remediation` string. |
| `item_add_failed` | validation passed but the cart refused the item |

A workspace billed by bank transfer does not need a saved payment method; it takes a
different pre-flight whose refusals are in the lane table below. After pre-flight
passes, a payment that cannot be initiated returns **`422`**
`{...,"code":"cart_pay_failed"}` (nothing was written; retryable).

**Order states** — the full set is `pending`, `awaiting_payment`, `processing`,
`completed`, `failed`, `cancelled`. Typical flow: `pending` → `processing` →
`completed` / `failed`; `awaiting_payment` is the parked state for a 3DS challenge or a
decline.

#### Payment lanes and refusal codes

Applies to the paid endpoints that answer with the cart envelope (see the router's Carts
pattern) on Stripe-billed plans; an externally billed plan has no lanes. CloudPress picks the lane for **each order** from the paying account's
billing state at the moment of the request — it is not fixed per workspace, not
selectable in the request, and not something to predict client-side. Branch on what
the response says:

| Lane | How the response shows it | What to do next |
|---|---|---|
| Up front (card) | no `payment.mode` in the envelope (`"upfront"` on order show), no `method`, no `billing` | the usual card flow above (`processing` → `succeeded`, or `awaiting_authentication`) |
| Post-pay | `payment.mode: "postpay"`, `payment.invoice_date`, and on the `202` a top-level `billing` object | nothing to pay now; the order is billed on the invoice dated `invoice_date`. Follow it on `GET /api/orders/:id` (`on_next_invoice`, then the invoice's `pending` / `processing` / `failed` / `succeeded`) |
| Bank transfer | `payment.method: "bank_transfer"` plus the transfer fields; `payment.status` `awaiting_bank_transfer` | the order provisions without a charge; pay the invoice by transfer using `instructions`. `succeeded` once it is paid |

**`billing` (202 after a post-pay checkout only):**

```json
"billing": { "mode": "postpay", "invoice_date": "2026-11-04",
  "entries": [ { "id": 812, "workspace_id": "<guid>", "order_id": "<uuid>", "kind": "order_line",
    "description": "...", "amount_cents": 1500, "discount_cents": 0, "tax_estimate_cents": 315,
    "currency": "eur", "period_start": "...", "period_end": "...", "state": "pending" } ] }
```

`entries` are the cart's charges (reversals left out); amounts are **tax-exclusive**
cents and `tax_estimate_cents` is an estimate — the invoice fixes the tax.
`workspace_id` is the workspace's API `id`; `order_id`, `period_start` and `period_end`
may be `null`.

**Bank-transfer fields** (inside `payment`, on the envelope and on order show):

| Field | Notes |
|---|---|
| `method` | `"bank_transfer"` |
| `invoice_id` | the invoice's GUID |
| `invoice_number` | also the transfer reference |
| `amount_due_cents` | what is still owed |
| `currency` | lowercase ISO code |
| `due_date` | `YYYY-MM-DD` |
| `instructions` | `{ type, reference, … }` — `type` `eu_bank_transfer` adds `account_holder_name`, `iban`, `bic`, `country`; `us_bank_transfer` adds `bank_name`, `routing_number`, `account_number`. **`null`** once the invoice is paid or void, and for a failed or cancelled order (or a cart whose orders all failed or were cancelled) |

All seven keys are emitted for a bank-transfer order, but the invoice-derived ones are
**`null`** until the invoice has been recorded — the status then falls back to the
card-lane rules.

**Refusals.** A refused order returns `{"errors":[...],"code":"..."}`, most with a
`remediation` string. Unless a row says otherwise, the order was not placed and the
request can be repeated once the cause is fixed.

| Status | `code` | Meaning |
|---|---|---|
| **`400`** | `billing_details_incomplete` | bank-transfer order: the paying account's billing contact lacks address, city or country |
| **`403`** | `billing_permission_required` | bank-transfer order: the user cannot manage billing on the paying account |
| **`409`** | `postpay_busy`, `bank_transfer_busy`, `sepa_checkout_busy` | another order of the same payer is being placed right now — retry in a few seconds |
| **`409`** | `bank_transfer_in_progress` | an earlier order of the payer never completed; repeating does not help — contact support |
| **`422`** | `outstanding_balance_exceeded`, `in_flight_limit_exceeded` | the order would take what the payer owes over a limit — pay open invoices; support can raise the limit |
| **`422`** | `payer_in_dunning` | the paying account has an overdue invoice — pay it, then order again |
| **`422`** | `instant_payment_method_required` | the order must be paid up front by card or iDEAL and the saved default cannot be charged that way (e.g. a direct-debit mandate) — make a card the default |
| **`422`** | `no_payment_method` | the order must be paid up front and the paying account has no saved payment method |
| **`422`** | `recent_dispute` | a returned payment or chargeback in the last 90 days |
| **`422`** | `postpay_pay_open_invoices` | the order cannot be placed until the paying account's open invoices are paid. For a user who can manage billing on the paying account the body adds `invoices` — `[{ id, number, amount_cents, currency, due_date, pay_url }]`, oldest first, `amount_cents` being what is still owed on each; for anyone else `invoices` is **absent** and `remediation` asks for such a user |
| **`422`** | `postpay_contact_support` | the order cannot be placed right now and only support can clear it |
| **`422`** | `postpay_payment_in_progress` | an earlier payment of the paying account is still settling, or its payment method could not be checked — retry in a few minutes |
| **`422`** | `postpay_add_payment_method` | a resize or other change to an existing service, and the paying account has no saved payment method — add a default one, then retry |
| **`422`** | `sepa_not_trusted` | the order cannot be paid by direct debit yet — make a card the default |
| **`422`** | `bank_transfer_refused` | the order cannot be invoiced for bank transfer |
| **`422`** | `postpay_route_changed` | the lane changed while the order was being placed — retry |
| **`422`** | `bank_transfer_failed` | stopped **after** the invoice was written — **do not repeat** (it would place a second order); contact support |
| **`422`** | `postpay_failed`, `postpay_retry` | stopped part way; the order may be completed automatically (a `remediation` saying not to repeat confirms it) — check `GET /api/orders` before any retry |

The four `postpay_pay_open_invoices` / `postpay_contact_support` /
`postpay_payment_in_progress` / `postpay_add_payment_method` refusals place no order and
charge nothing, and always carry `remediation`. They also carry
`reason`, the underlying cause: one of `payment_in_progress`, `recent_dispute`,
`payer_in_dunning`, `no_payment_method`, `postpay_over_limit`, `postpay_pay_up_front`,
`first_payment_settling` or `not_trusted_bank_only` (handle unknown values). The older
codes in this table are still returned on other paths, so a client needs both.

The limit refusals may add `outstanding_cents`, `limit_cents`, `order_cents` and
`currency`; which appear depends on the refusal path and on whether the user can manage
billing on the paying account, so treat each as optional. Other `422` codes this step
can return include `trial_upgrade_first`, `trial_site_only`, `first_term_credit_blocked`
and `cart_inactive` — read `errors` for those.

#### POST /api/orders/domain — register or transfer a domain
Places a **paid** domain order (register or transfer a TLD registration) through the same cart/billing flow as site orders. Distinct from `POST /api/orders` (which creates sites). **OAuth-blocked** — requires a **user-scoped** credential (a system account-bearer key → `401 user_required`). Requires `X-Auth-Account` and the `domain-registration` feature flag (off → `503 feature_disabled`); trial accounts → `403 trial_account`.

```json
{
  "domain": {
    "name": "example.com",
    "action": "register",
    "authcode": "<epp-code>",
    "nameserver_mode": "custom",
    "nameservers": ["ns1.example.net", "ns2.example.net"],
    "contact": { "first_name": "Jane", "last_name": "Doe", "country": "US", "email": "jane@example.com", "phone": "+1.2125551234", "organization": "...", "street_address": "...", "post_code": "...", "city": "...", "state": "...", "extra_properties": {} },
    "contact_source": { "registration_id": 4217 },
    "role_contacts": { "admin": { "source": "same_as_owner" }, "billing": { "source": "existing", "source_registration_id": 4217 }, "tech": { "source": "new", "first_name": "...", "...": "..." } }
  },
  "callback": { "url": "https://your-app.com/webhook", "authorization": "Bearer your-secret" }
}
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain.name` | String | Yes | FQDN; normalized & validated. |
| `domain.action` | String | No | `register` (default) or `transfer`. |
| `domain.authcode` | String | Cond. | Required for `transfer` when the TLD demands it. |
| `domain.nameserver_mode` | String | No | `default` (CloudPress nameservers; also when absent), `keep` (**transfer only**: keep the domain's current nameservers) or `custom`. `keep` and `custom` create no DNS zone — the domain's DNS is hosted elsewhere. A `custom` list identical to the account's own nameservers is treated as `default`. |
| `domain.nameservers` | Array of String | Cond. | Required with `custom`, refused with any other mode: 2–4 distinct hostnames, none inside the domain being ordered (that would need glue records). |
| `domain.contact` | Object | Cond. | Inline registrant — required unless `contact_source` is given. `street_address`, `post_code`, `city`, `country` (ISO-2), `email`, `phone` are required, plus **at least one** of `first_name` / `last_name` (put a single-word name in `last_name`). `phone` in `+CC.NUMBER` form; a national number is converted using `country`. |
| `domain.contact_source` | Object | Cond. | `{ "registration_id": <integer> }` — reuse an owned registration's contacts instead of `contact`. **Integer, not the GUID — read the warning below.** |
| `domain.role_contacts` | Object | No | `admin`/`billing`/`tech`; each `{ source: "same_as_owner"\|"existing"\|"new", source_registration_id?, ...contact fields }`. `source_registration_id` is the same integer identifier as `contact_source.registration_id`. |
| `callback` | Object | No | Same webhook shape as site orders. |

**Response — always `202 Accepted`**, identical cart envelope to `POST /api/orders` (poll `cart.poll_url` / order `poll_url`).

> **`contact_source.registration_id` is the domain registration's integer primary key —
> *not* the `id` the API hands you.** The lookup runs against the account's domain
> registrations by their integer `id`, while `GET /api/domain_registrations` and
> `GET /api/domain_registrations/:id` both key on, and return as `id`, a **separate
> `guid` column**. So the identifier a caller reads back from the domain-registration
> API is exactly the value that will *not* work here: passing it gets you `400`
> `invalid_contact_source`, which reads like "you don't own that registration" rather
> than "wrong identifier". The same applies to `role_contacts.*.source_registration_id`.
> The API exposes no lookup that returns the integer key, so this parameter is usable
> only when you already hold it out of band.

**Errors:** `400` `invalid_action` / `invalid_domain` / `unsupported_tld` / `pricing_unavailable` / `invalid_nameservers` (unknown `nameserver_mode`, `keep` on a register, a bad `custom` list, or `nameservers` without mode `custom`) / `authcode_required` / `incomplete_contact` / `invalid_contact` / `invalid_contact_source` / `no_default_payment_method` / `account_cannot_order` (`"Account unable to create orders."`); `422` `domain_unavailable` (register only) / `domain_availability_unknown` (register only) / `domain_add_failed` / `domain_contact_invalid` / `domain_contact_needs_augmentation` / `cart_pay_failed`; `503` `feature_disabled`; `403` `trial_account`; `401` `user_required`; plus the [payment-lane refusals](#payment-lanes-and-refusal-codes).

The two contact rejections carry extra keys alongside `errors` and `code`:

| Code | Status | Extra key |
|---|---|---|
| `domain_contact_invalid` | `422` | `violations` — what the registry rejected about the registrant contact |
| `domain_contact_needs_augmentation` | `422` | `needs_augmentation` — the additional fields this TLD requires; resubmit with them filled in |

Both are raised after the inline contact is validated, and any contacts created during
the attempt are torn down, so a retry starts clean. (An order that stopped part way —
`bank_transfer_failed`, or a post-pay order left in progress — keeps its contacts.)

> **`domain_unavailable` vs `domain_availability_unknown`** — both are `422` on a
> register, and the difference is a claim about the name versus no claim at all.
> `domain_unavailable` means the registry said the name is not registerable.
> `domain_availability_unknown` means the availability check itself failed, so
> CloudPress cannot say either way — **retry it**, and do not tell the customer the
> name is taken or offer alternatives.

#### PATCH /api/orders/:id — no-op stub, returns `400`.
#### DELETE /api/orders/:id — cancel order. Returns **`202`**.

Empty body. An order in `pending`, `awaiting_payment` or `processing` whose direct debit
has not settled yet is refused with **`422`** `{"errors":[...],"code":"payment_processing"}`
— it cannot be canceled until the debit settles.

---

### Carts

**Route:** `GET /api/carts/:token` — **requires `X-Auth-Account`**; scope `billing:read`. Poll cart state during the async window after `POST /api/orders` or a site plan change. Response mirrors the order-create envelope (`status`, `cart`, `payment`, `orders`) — including the envelope's own `payment.status` enum, the lane-specific `payment` keys and the absolute `poll_url`s described there — but never the top-level `billing` object, which only the `202` of a post-pay checkout carries. Scoped to your own account; unknown token → `404`.

---

### Mailspace

**Base route:** `/api/mailspace` — mail hosting for a domain. Scopes
`mailspace:read` (list/show) / `mailspace:write` (create/resize/delete). Create and
resize flow through the same cart and [payment lanes](#payment-lanes-and-refusal-codes)
as orders and return the same `202` envelope; delete is synchronous.

Requires the mail platform to be configured — otherwise every write returns **`503`**
`{"errors":["The mail server is not configured."],"code":"stalwart_unavailable"}`.

**Account scoping.** Only `POST` requires an account context: without
`X-Auth-Account` (or an account-scoped credential) it returns **`400`**
`{"errors":[...],"code":"account_required"}`. List/show/resize/delete fall back to the
mailspaces the token's user can reach across their workspaces. **Create, resize and
delete** require **edit access** on the account being billed — for a create that is the
account you sent in `X-Auth-Account`, otherwise it is the mailspace's own account. Fail
it and you get **`403`** `{"errors":["Not Authorized"]}` — note this one carries no
`code`. **Create and resize** additionally require **billing permission** on the account
being billed (its own billing role, or billing rights on the account that pays for it);
edit access alone is not enough, and the refusal is **`403`**
`{"errors":["Not Authorized"],"code":"not_authorized"}` — the same message, but *with*
a `code`. List and show are not role-gated beyond that scoping.
An unknown id is an empty **`404`**.

**Holds.** Resize and delete are refused while the mailspace is on a staff or dunning
hold: **`403`** `{"errors":["This mailspace is on hold and cannot be modified. Please contact support."],"code":"mailspace_suspended"}`.
A hold is not a permission failure — edit access does not override it.

#### GET /api/mailspace — list

```json
{ "mailspaces": [ { "id": "<guid>", "domain": "example.com", "account_name": "Acme",
  "package": "mail_5", "package_name": "Mailspace 5GB", "status": "active",
  "storage_gb": 5, "max_mailboxes": 20, "used_mb": 1024, "mailbox_count": 2,
  "provisioned": true, "verified": true, "needs_domain_verification": false,
  "pending_deletion": false, "delete_scheduled_at": null,
  "created_at": "...", "updated_at": "...",
  "account": { "id": "<guid>", "name": "Acme" } } ] }
```

Active **and** pending-deletion mailspaces are listed; purged ones are gone.

**Package keys.** The seeded mail catalog is `mail_5`, `mail_20`, `mail_50`, `mail_200`
and `mail_500` — the five tiers, sized 5/20/50/200/500 GB with 20/50/100/100/100
mailboxes. Any other value on create or resize is rejected with `400 unknown_product`.
Mail is sold **annual-only**, one flat price per tier.

| Field | Type | Notes |
|-------|------|-------|
| `id` | String (GUID) | The `:id` segment on the other routes. |
| `domain` | String | The mailspace's primary mail domain. |
| `package` / `package_name` | String | Plan key and its display name. |
| `status` | String | Provisioning/lifecycle status: `pending`, `active`, `suspended` or `inactive`. |
| `storage_gb` / `max_mailboxes` | Integer | The plan's included limits. |
| `used_mb` / `mailbox_count` | Integer | Current usage. `used_mb` is a cached figure, refreshed when a resize is evaluated. |
| `provisioned` | Boolean | `false` until the mail tenant exists. |
| `verified` | Boolean | Domain ownership proven. |
| `needs_domain_verification` | Boolean | `true` while a DNS TXT record is still outstanding — the record itself is in the **show** payload's `verification` block. |
| `pending_deletion` | Boolean | Soft-deleted; locked to restore/purge. |
| `delete_scheduled_at` | String (ISO 8601) / null | The frozen purge date; `null` while live. |

#### GET /api/mailspace/:id — show

The list fields plus:

```json
{ "mailspace": { "...": "...", "synced_at": null, "webmail_url": "https://webmail.example.com", "webmail_ready": false,
  "verification": { "txt_prefix": "_mailspace-verify", "txt_host": "_mailspace-verify.example.com", "txt_value": "<token>" },
  "subscription": { "id": "<guid>", "status": "active", "created_at": "...", "updated_at": "...",
    "price": { "amount_cents": 3000, "term": "annual" } },
  "account": { "id": "<guid>", "name": "Acme" } } }
```

- `webmail_ready` (Boolean, always present) says whether `webmail_url` actually serves yet — the hostname needs live DNS and a certificate first, and until then it answers with a name mismatch. Link customers to webmail on `webmail_ready`, not on the URL being present.
- `verification` is present **only** while `needs_domain_verification` is `true` — add
  a TXT record at `txt_host` with the value `txt_value` to prove ownership. `txt_prefix`
  is the label the host is built from. A domain the workspace already owns skips
  verification entirely and never gets this block.
- `webmail_url` is `https://webmail.` + the mailspace's mail domain.
- `subscription` is omitted when there is none. `price.term` is `annual` for every
  catalog tier; `amount_cents` is that tier's flat annual price.
- Served from local state — this endpoint does **not** make a live call to the mail
  platform.
- **`synced_at` is not a freshness indicator for `used_mb` / `mailbox_count`.** It is
  stamped only when the mailspace is opened in the control panel, so for a mailspace
  managed purely through the API it stays **`null`** indefinitely while `used_mb` and
  `mailbox_count` do keep updating (a resize refreshes them). The timestamp that
  actually tracks those figures is not exposed in this payload, so there is no field
  here you can use to age them.

#### POST /api/mailspace — purchase. Returns **`202`**.

```json
{ "domain": "example.com", "package": "mail_5" }
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain` | String | Yes | FQDN. Must be a domain that actually **exists** (registered with CloudPress or elsewhere). |
| `package` | String | No | One of the catalog keys (`mail_5` … `mail_500`). Omitted, you get the **smallest** tier — `mail_5` in the standard catalog. |

Response is the same cart envelope as [`POST /api/orders`](#orders) — poll
`cart.poll_url`. The mailspace record itself is minted only once payment settles; for
a domain the workspace does not already own it lands awaiting verification, and
`GET /api/mailspace/:id` then carries the `verification` block.

**On a purchase, a declined off-session charge is still a `202`** — the envelope reports
`payment.status: "awaiting_authentication"` with a `payment.hosted_invoice_url` to pay
through. Branch on `payment.status`, not on the HTTP status alone. (A *resize* behaves
differently — see `PATCH` below.)

**Codes:** `400` `account_required` / `invalid_domain` / `unknown_product` /
`no_default_payment_method` (body also carries a `remediation` string); `422`
`domain_not_registered` / `mailspace_exists` / `cart_item_rejected` /
`cart_pay_failed`; `403` `not_authorized` (billing permission); `503`
`stalwart_unavailable`; plus the [payment-lane refusals](#payment-lanes-and-refusal-codes).

`mailspace_exists` also fires for a **soft-deleted** mailspace on that domain: the mail
domain stays claimed for the whole retention window, so restore the existing one
instead of buying a second.

#### PATCH /api/mailspace/:id — resize the package. Returns **`202`**.

```json
{ "package": "mail_50" }
```

`package` (required) is the only parameter, and must be one of the catalog keys
(`mail_5` … `mail_500`). Same cart envelope as `POST` — but **not** the same
declined-charge behavior:

> **A declined resize does not report `awaiting_authentication`.** This is not a Mailspace
> quirk — it applies to every resize, because every resize builds a proration cart. See
> the rule and the per-operation table under [Carts](#carts). Branch on a non-null
> `payment.hosted_invoice_url`.

**Codes:** `400` `unknown_product` / `no_default_payment_method`; `403`
`mailspace_suspended`; `422` `pending_delete` / `package_unchanged` /
`not_provisioned` / `resize_unavailable` / `downgrade_blocked` / `cart_item_rejected` /
`cart_pay_failed`; `403` `not_authorized` (billing permission); `503`
`stalwart_unavailable`; plus the [payment-lane refusals](#payment-lanes-and-refusal-codes)
— a resize can also answer `422` `postpay_change_refused` (the change cannot be priced
for a later invoice right now).

| Code | Meaning |
|---|---|
| `pending_delete` | Scheduled for deletion; cannot be resized. |
| `package_unchanged` | Already on that plan. |
| `not_provisioned` | The mail tenant does not exist yet. |
| `resize_unavailable` | Stripe-billed plan with no Stripe-linked subscription to prorate against. Externally-billed plans are not gated by this. |
| `downgrade_blocked` | The target plan is smaller than current mailbox count or stored mail. Usage is refreshed before the check, so this reflects live consumption. |

#### DELETE /api/mailspace/:id — soft-delete. Returns **`200`** (empty body).

Opens the retention window. Idempotent — deleting an already-pending-deletion mailspace
succeeds without changing anything. **Restore** is a control-panel operation with no API
route. **Purge** — an immediate, permanent hard-delete that ends the retention window
early — *is* an API endpoint: see
[Mailspace Purge](endpoints-mailspace.md#mailspace-purge).

**Codes:** `403` `mailspace_suspended`; `422` `delete_failed`; `503`
`stalwart_unavailable`.
