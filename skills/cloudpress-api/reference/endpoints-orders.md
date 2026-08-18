# Orders & Carts

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Orders

**Base route:** `/api/orders` — **requires `X-Auth-Account`**. Index/show scope `billing:read`; **create/update/destroy are OAuth-blocked** (session/API-key only). Ordering now flows through the cart/billing system and charges the account's **default saved payment method off-session** — there is no Stripe checkout redirect.

#### GET /api/orders — list account orders
```json
{ "orders": [ { "id": "<uuid>", "status": "completed", "created_at": "...", "updated_at": "...", "location": "us-east", "account": { "id": "<guid>", "name": "Acme" } } ] }
```
`location` is the order's location `short_name`, or **`null`** for orders with no location (e.g. domain-registration orders) — both index and show now render `location: null` rather than erroring.

#### GET /api/orders/:id — view order
```json
{
  "order": { "id": "<uuid>", "status": "completed", "created_at": "...", "updated_at": "...", "location": "us-east" },
  "tasks": [ { "id": 123, "status": "OK" } ],
  "site": { "id": "<guid>", "name": "my-site", "domain": "my-site.cloudpress.io", "variant": "vanilla", "location": "us-east",
    "ssh_data": { "ipaddr": "192.0.2.10", "username": "user", "password": "...", "port": "22" } },
  "subscription": { "id": "<guid>", "status": "active", "bucket_type": "...", "bucket_year": 2026, "bucket_month": 6, "stripe_id": "..." },
  "payment": { "status": "succeeded", "method_type": "card", "hosted_invoice_url": "...", "amount_charged_cents": 1000, "credit_applied_cents": 0 },
  "account": { "id": "<guid>", "name": "Acme" },
  "user": { "id": "<guid>", "email": "jane@example.com" }
}
```

#### POST /api/orders — create a site
```json
{
  "site": { "name": "my-wordpress-site", "variant": "vanilla", "location": "us-east", "plan": "starter", "term": "monthly" },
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
  "cart":    { "token": "<cart_token>", "status": "...", "rollup_status": "...", "poll_url": "/api/carts/<token>" },
  "payment": { "status": "...", "method_type": "card", "hosted_invoice_url": "..." },
  "orders":  [ { "id": "<uuid>", "status": "pending", "poll_url": "/api/orders/<id>" } ]
}
```
Poll `cart.poll_url` (or each order's `poll_url`) until orders materialize. Payment is charged off-session; `payment.status` may be `processing`, `awaiting_authentication` (3DS required — direct the user to `hosted_invoice_url`), `succeeded`, or `failed` (decline).

**Pre-flight / validation errors — `400` (not 422):** `no_default_payment_method`; unknown `variant` / `location` / `term` / `product`; variant not available; missing pricing; `"Account unable to create orders."` After pre-flight passes, a payment that cannot be initiated returns **`422`** `{...,"code":"cart_pay_failed"}`.

**Order states:** `pending` → `processing` → `completed` / `failed`; `awaiting_payment` (parked for 3DS/decline); `cancelled`.

#### POST /api/orders/domain — register or transfer a domain
Places a **paid** domain order (register or transfer a TLD registration) through the same cart/billing flow as site orders. Distinct from `POST /api/orders` (which creates sites). **OAuth-blocked** — requires a **user-scoped** credential (a system account-bearer key → `401 user_required`). Requires `X-Auth-Account` and the `domain-registration` feature flag (off → `503 feature_disabled`); trial accounts → `403 trial_account`.

```json
{
  "domain": {
    "name": "example.com",
    "action": "register",
    "authcode": "<epp-code>",
    "contact": { "first_name": "Jane", "last_name": "Doe", "country": "US", "email": "jane@example.com", "phone": "+1.2125551234", "organization": "...", "street_address": "...", "post_code": "...", "city": "...", "state": "...", "extra_properties": {} },
    "contact_source": { "registration_id": "<guid>" },
    "role_contacts": { "admin": { "source": "same_as_owner" }, "billing": { "source": "existing", "source_registration_id": "<guid>" }, "tech": { "source": "new", "first_name": "...", "...": "..." } }
  },
  "callback": { "url": "https://your-app.com/webhook", "authorization": "Bearer your-secret" }
}
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain.name` | String | Yes | FQDN; normalized & validated. |
| `domain.action` | String | No | `register` (default) or `transfer`. |
| `domain.authcode` | String | Cond. | Required for `transfer` when the TLD demands it. |
| `domain.contact` | Object | Cond. | Inline registrant — required unless `contact_source` is given. ISO-2 `country`, E.164 `phone`. |
| `domain.contact_source` | Object | Cond. | `{ "registration_id": "<guid>" }` — reuse an owned registration's contacts instead of `contact`. |
| `domain.role_contacts` | Object | No | `admin`/`billing`/`tech`; each `{ source: "same_as_owner"\|"existing"\|"new", source_registration_id?, ...contact fields }`. |
| `callback` | Object | No | Same webhook shape as site orders. |

**Response — always `202 Accepted`**, identical cart envelope to `POST /api/orders` (poll `cart.poll_url` / order `poll_url`).

**Errors:** `400` `invalid_action` / `invalid_domain` / `unsupported_tld` / `pricing_unavailable` / `authcode_required` / `incomplete_contact` / `invalid_contact` / `invalid_contact_source` / `no_default_payment_method` / `"Account unable to create orders."`; `422` `domain_unavailable` (register only) / `domain_add_failed` / `cart_pay_failed`; `503` `feature_disabled`; `403` `trial_account`; `401` `user_required`.

#### PATCH /api/orders/:id — no-op stub, returns `400`.
#### DELETE /api/orders/:id — cancel order. Returns **`202`**.

---

### Carts

**Route:** `GET /api/carts/:token` — **requires `X-Auth-Account`**; scope `billing:read`. Poll cart state during the async window after `POST /api/orders` or a site plan change. Response mirrors the order-create envelope (`status`, `cart`, `payment`, `orders`). Scoped to your own account; unknown token → `404`.
