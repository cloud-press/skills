# Billing Webhooks

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

Outbound webhooks that CloudPress **sends to your billing system** when a **site's subscription** or a **domain registration** lifecycle changes. They exist so an external biller (a plan with `payment_method: none` that invoices customers outside Stripe) can mirror provisioning, resizing, ownership moves, teardown, and domain registry events into its own books.

Both resource types share the same plan endpoint, envelope, and delivery behavior; they differ only in the payload block — `site` vs `domain`.

> **Direction matters.** These are *outbound* (CloudPress → your endpoint). They are unrelated to the *inbound* Stripe webhooks (`invoice.paid`, `payment_intent.succeeded`, …) that CloudPress receives from Stripe, and to the *inbound* registrar (RTR) webhooks CloudPress receives from the domain registrar. Don't conflate the three.

### Configuration

Billing webhooks are configured **per billing plan** by an account/reseller admin in the CloudPress admin UI — **there is no public API endpoint to manage billing plans or their webhook settings**. Three fields on the plan control delivery:

| Field | Type | Notes |
|-------|------|-------|
| `webhook_enabled` | Boolean | Master on/off switch (default `false`). |
| `webhook_url` | String | The HTTPS endpoint that receives the POST. |
| `webhook_auth` | String | Sent **verbatim** as the `Authorization` request header value. Supply the full header value you want — e.g. `Bearer <secret>`, `Token <secret>`, or a raw token. Optional; omitted header if blank. |

Webhooks fire only when **both** `webhook_enabled` is true **and** `webhook_url` is present. Otherwise the event is silently dropped (no retry, no error).

### Events

The event name is delivered in the `action` field; the resource block (`site` or `domain`) identifies the kind.

**Site-subscription events** (payload block `site`):

| `action` | When it fires |
|----------|---------------|
| `created` | A newly ordered site finished provisioning and its subscription became active. |
| `resized` | A site's plan/resources changed (resize / plan-change completed). |
| `owner_change` | A site was transferred to a different owning account. |
| `deleted` | A site was deleted. |

**Domain-registration events** (payload block `domain`). Billable events carry a populated `price`; lifecycle-only events send `price: null`:

| `action` | Billable | When it fires |
|----------|----------|---------------|
| `registered` | ✅ create | A new registration completed. |
| `transferred_in` | ✅ transfer | An inbound transfer completed. |
| `renewed` | ✅ renew | Registry expiry advanced (auto-renew, manual renew, or recovery renew). |
| `restored` | ✅ combined | Redemption recovery completed — `price` is the combined restore + renewal amount (single recovery invoice). |
| `registrant_change` | ✅ registrant_change | A registrant/owner-contact change completed. |
| `privacy_enabled` | ✅ privacy | WHOIS privacy turned on (may be `$0`/`null` on some TLDs). |
| `local_contact_added` | ✅ local_contact | A required local/registry contact was added. |
| `transferred_out` | — | Domain transferred away to another registrar. |
| `expired` | — | Domain passed expiry (OK → EXPIRED). |
| `redemption` | — | Domain entered the redemption/recovery phase. |
| `purged` | — | A lapsed domain was purged at the registry. |
| `privacy_disabled` | — | WHOIS privacy turned off. |
| `local_contact_removed` | — | A local/registry contact was removed. |
| `auto_renew_enabled` | — | Auto-renew turned on (incl. an external/registry-portal change synced back, or re-enabled on recovery). |
| `auto_renew_disabled` | — | Auto-renew turned off (incl. an automatic dunning lock on non-payment). |

Status/expiry domain events (`registered`, `transferred_in`, `renewed`, `expired`) are claimed single-winner — the registration records the last lifecycle event it emitted and a given logical event can only be claimed once — so concurrent registry syncs emit each of them exactly once. `auto_renew_enabled`/`auto_renew_disabled` are at-least-once (a rare duplicate is accepted) and also send the workspace's billing owner an email. All domain hooks are fully rescued — a webhook failure never rolls back or aborts the domain operation.

### Delivery semantics

- **Method/body:** HTTP `POST` with a JSON body to `webhook_url`.
- **Headers:** `Authorization: <webhook_auth>` (verbatim, omitted if blank) and `Accept: application/json`.
- **Timeout:** 30 seconds per attempt.
- **Success:** any HTTP `2xx`. Anything else (or a connection failure/timeout) is treated as a failed delivery.
- **Retries:** failed deliveries are retried with backoff — every **2 min** for the first 5 minutes, then every **5 min** up to 10 minutes old, then every **15 min** — and **give up 4 hours** after the first attempt. Make your receiver idempotent (an event may be delivered more than once).
- **Asynchronous:** delivery happens out of band on a background queue. It is **not** part of the originating API call's response; the API returns/queues its task or cart as usual and the webhook arrives separately once the work completes.

### Payload

The POST body is a JSON object with two top-level keys: `action` (the event name) and a resource block — `site` for site events, `domain` for domain events. Route on which key is present; the `domain` block additionally carries `"object": "domain_registration"`.

**Site payload** — `site` is the full site representation (same shape as `GET /api/sites/:id`):

```json
{
  "action": "created",
  "site": {
    "id": "83426e2f-58f4-4e7e-99bc-b76b07a31574",
    "name": "adminsacc-dbe11dadb7eb9f9e",
    "primary_domain": "youthful-buck49235.example.com",
    "created_at": "2024-09-25T22:29:21.612Z",
    "updated_at": "2024-09-25T22:33:13.589Z",
    "location": "pdx",
    "region": "pdx01",
    "bunny_id": "1234567",
    "bunny_cname": "youthful-buck49235.b-cdn.net",
    "package": "pro",
    "php_version": "8.3",
    "domain_cname": "youthful-buck49235.b-cdn.net",
    "sftp_base_path": "/home/sites/83426e2f",
    "dunning_suspended": false,
    "account": {
      "id": "16512906-c2b0-4c98-ac20-b1389838aa06",
      "name": "acme2"
    },
    "subscription": {
      "id": "6d8bf084-ed11-4378-8531-ef584da08439",
      "status": "active",
      "created_at": "2024-09-25T22:33:13.581Z",
      "updated_at": "2024-09-25T22:33:14.333Z",
      "price": {
        "amount_cents": 5000,
        "term": "monthly"
      },
      "product": {
        "id": "pro",
        "name": "Pro"
      }
    }
  }
}
```

**`site` fields:**

| Field | Type | Notes |
|-------|------|-------|
| `id` | String (UUID) | Site GUID. |
| `name` | String | Internal site name. |
| `primary_domain` | String | Current primary domain. |
| `created_at` / `updated_at` | String (ISO 8601) | Timestamps. |
| `location` | String | Location short name (e.g. `pdx`). |
| `region` | String | Region short name (e.g. `pdx01`). |
| `bunny_id` | String | Bunny pull-zone ID. |
| `bunny_cname` | String | Bunny CDN CNAME. |
| `package` | String | Product/package short name. |
| `php_version` | String | Active PHP version. |
| `domain_cname` | String | CDN CNAME target (same as `bunny_cname`). |
| `sftp_base_path` | String | SFTP base path. |
| `dunning_suspended` | Boolean | `true` if the site is locked behind an unpaid invoice (subscription `status` can still read `active` while suspended). |
| `account` | Object | `{ id, name }` — the **owning** account, unless overridden below. |
| `subscription` | Object | `{ id, status, created_at, updated_at, price: { amount_cents, term }, product: { id, name } }`. Note the site `price` has **no** `currency` field (the domain `price` does). |

**Domain payload** — `domain` is the registration representation with a `price` block appended:

```json
{
  "action": "registered",
  "domain": {
    "id": "b2c3d4e5-6789-4abc-9def-0123456789ab",
    "object": "domain_registration",
    "name": "example.com",
    "status": "OK",
    "expires_at": "2026-09-25T00:00:00.000Z",
    "auto_renew": true,
    "privacy_protect": false,
    "tld": "com",
    "recovery_phase": null,
    "account": { "id": "16512906-c2b0-4c98-ac20-b1389838aa06", "name": "acme2" },
    "price": { "amount_cents": 1200, "currency": "usd", "term": "yearly" }
  }
}
```

**`domain` fields:**

| Field | Type | Notes |
|-------|------|-------|
| `id` | String (UUID) | Domain registration GUID. |
| `object` | String | Always `domain_registration` (use to distinguish from a `site` payload). |
| `name` | String | The domain name. |
| `status` | String | Registry status (e.g. `OK`, `EXPIRED`, `PENDING_TRANSFER`). |
| `expires_at` | String (ISO 8601) | Current registry expiry. |
| `auto_renew` | Boolean | Whether auto-renew is enabled. |
| `privacy_protect` | Boolean | Whether WHOIS privacy is active. |
| `tld` | String | The TLD (e.g. `com`). |
| `recovery_phase` | String / null | Redemption/recovery phase, or `null` when not in recovery. |
| `account` | Object | `{ id, name }` — the **owning** account, unless overridden below. |
| `price` | Object / null | `{ amount_cents, currency, term }` for billable events, else `null`. `currency` is the plan currency (ISO, lowercase); for `restored`, `term` is the renewal term. |

**Sub-account billing.** When the owning account is a **sub-account** of a different billing account, the payload identifies both: `account` is set to the **billing (parent) account** and an extra `sub_account` block (inside the `site`/`domain` block) names the actual owner. Applies to both payload types.

```json
{
  "action": "resized",
  "site": {
    "id": "…",
    "account":     { "id": "<billing-account-guid>", "name": "Parent Co" },
    "sub_account": { "id": "<owner-account-guid>",   "name": "Child Team" },
    "subscription": { "…": "…" }
  }
}
```

### What does NOT trigger a billing webhook

Billing webhooks cover **site subscription and domain-registration lifecycle** events. The following do **not** emit a billing webhook — even when paid:

- **Backups, restores, cache, Shield, and other per-site task operations.** Track these via task polling or a per-request completion callback.
- **Order/invoice mechanics** (charges, refunds, payment status). Billing webhooks describe *service lifecycle*, not invoice state; for order-level detail use [Orders](endpoints-orders.md#orders) and the registrar [processes](endpoints-domains.md#domain-registration-processes).

### Billing webhooks vs. completion callbacks

These are two distinct mechanisms — don't confuse them:

| | Billing webhook | Completion callback |
|---|---|---|
| Configured on | The **billing plan** (admin UI) | **Per request**, in the `callback` object on `POST /api/orders` (or seeded into a task) |
| Scope | All site and domain lifecycle events under that plan | The single task/order it was attached to |
| Fires for | Site events (`created`, `resized`, …) and domain events (`registered`, `renewed`, …) | Completion of that specific async task |
| Body | `{ "action", "site" }` or `{ "action", "domain" }` | `{ "timestamp", "success", "data" }` (the task's result) |

See [Async Patterns → Completion callback](../SKILL.md#async-patterns) for the per-request callback contract.
