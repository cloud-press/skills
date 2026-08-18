# Domains & Domain Registration

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Domains

**Base route:** `/api/domains` — scopes `domains:read`. (Manages WordPress site hostnames — distinct from [Domain Registration](#domain-registration).)

#### GET /api/domains
List domains. Returns `{ "domains": [ ... ] }`.

#### GET /api/domains/:id
View one domain. Returns a **single object** (not an array):

```json
{
  "domain": {
    "id": "<guid>", "hostname": "example.com",
    "site_id": "<guid>", "account_id": "<guid>",
    "dns_zone": { ... }, "dns_zone_records": [ ... ],
    "created_at": "...", "updated_at": "..."
  }
}
```

#### POST /api/domains/query
Search domains by **substring** anywhere in the hostname.
```json
{ "q": "example" }
```

#### POST /api/domains/available
Check availability.
```json
{ "hostname": "example.com" }
```
- `200` + `{"status":"example.com is unavailable"}` — exists in the system
- `404` + `{"status":"example.com is available"}` — free
- `422` — invalid/missing hostname

---

### Domain Registration

> **Registrar feature** — registering, transferring, and managing TLD registrations (distinct from `/api/domains`, which manages site hostnames). **Gated by the `domain-registration` feature flag** — when off, every endpoint below returns **`503`** `{"errors":[...],"code":"feature_disabled"}`. Scopes `domains:read` / `domains:write`. All require an account context (`X-Auth-Account` / `400` if missing). Mutations require `can_edit`. Registrar operations may be async (202 + `pending_process`).

#### Domain Contacts

**Base route:** `/api/domain_contacts`. `:id` is the numeric contact ID. Contact object:
```json
{ "id": 42, "handle": "CONTACT-12345", "first_name": "Jane", "last_name": "Doe",
  "organization": "Acme Inc", "street_address": "1 Main St", "post_code": "10001", "city": "New York",
  "state": "NY", "country": "US", "email": "jane@example.com", "phone": "+1.2125551234",
  "extra_properties": {}, "validations": [], "split_from_id": null, "created_at": "...", "updated_at": "..." }
```
- `GET /api/domain_contacts` — list (optional `q`). Scope `domains:read`.
- `GET /api/domain_contacts/:id` — view.
- `POST /api/domain_contacts` — create (registrar + local). **`201`**. Body: `tld_id` or `tld_name`, plus `domain_contact.{first_name,last_name,organization,street_address,post_code,city,state,country,email,phone,extra_properties}`. `country` is ISO-2; `phone` E.164 `+CC.NUMBER`. Unknown TLD → `404 tld_not_found`.
- `PATCH /api/domain_contacts/:id` — update; may split if some domains reject. `200` or `202` (`pending_process`).
- `DELETE /api/domain_contacts/:id` — only if unused; orphan contacts need `tld_id`/`tld_name` (else `422 tld_required_for_orphan`). `204`. In use → `422 contact_in_use`.
- `POST /api/domain_contacts/:id/resend_verification` — `{ "status": "queued" }`.

#### Domain Registrations

**Base route:** `/api/domain_registrations`. `:id` is the registration **guid**. Mutations are rejected with `409 registration_busy` while a process is in flight. The canonical object includes `id, name, status, expires_at, auto_renew, locked, privacy_protect, dnssec_enabled, server_transfer_prohibited, nameservers, tld{id,name,registrar}, owner_contact, admin_contact, tech_contact, billing_contact, pending_async, rtr_process_id, rtr_process_status, transfer_out_pending, push_transfer_pending, subscription_id, feature_flags{...}, fees{...}`.

- `GET /api/domain_registrations` — list (optional `q`). Scope `domains:read`.
- `GET /api/domain_registrations/:id` — show (+ `dns_zone`, `linked_site`, `transfer_out` when applicable).
- `POST /api/domain_registrations/check` — availability for `{ "domain": "example.com" }`. Returns `domain`, `available`, `premium`, `owned_by_account`, `reason`, `create_price`, `transfer_price` (price objects `{amount_cents, currency}`). `available` is only `true` when both available and a `create_price` exists. Errors: `422` `missing_domain`/`invalid_domain`/`unknown_tld`; `502` `registrar_unavailable`. (To register/transfer, place an order via `POST /api/orders/domain`.)
- `POST /api/domain_registrations/suggestions` — alternates for `{ "domain": "..." }`. Errors: `422` `missing_domain`; `503` `missing_api_key`; `502` `registrar_unavailable`.
- `PATCH /api/domain_registrations/:id` — `{ "domain_registration": { "auto_renew": true } }`. Returns show + `scenario`.
- `PATCH .../:id/nameservers` — `{ "nameservers": [...] }`. Async-capable. Empty list → `422 nameservers_required`.
- `PATCH .../:id/lock` — `{ "locked": true }`. Async-capable. `422 lock_unsupported` if the TLD can't lock; `422 server_transfer_prohibited` if a server-transfer-prohibited lock is set.
- `PATCH .../:id/privacy` — `{ "privacy_protect": true }`. Async-capable. `422 privacy_unsupported` if the TLD has no WHOIS privacy. The fee gate fires **only when enabling** on a metered TLD → **`402 payment_required`** (with `price` whose `role` is `privacy`, plus `portal_url`); disabling is always free.
- `PATCH .../:id/dnssec` — `{ "mode": "enable"|"disable"|"add_keys", "key_data": [ { "flags", "algorithm", "publicKey" } ] }`. `422 invalid_mode` for an unknown mode; `422 dnssec_no_keys` when keys are required but absent.
- `PATCH .../:id/holder` — **in-place** registrant edit/change; `holder_contact.action_mode` = `edit_current`|`change`. The fee gate fires **only on `change`** on a metered TLD → `402 payment_required` (price `role` = `registrant_change`). `404 source_contact_not_found` if `source_domain_contact_id` resolves to nothing; `409 reverification_required` when validated fields change without `confirm_reverification: "1"`. For a **billable** registrant change placed as an order, use `POST .../:id/registrant_change` (below).
- `PATCH .../:id/contacts` — set admin/tech/billing role contacts (`{role}_contact.source` = `same_as_owner`|`existing`|`new`).
- `GET .../:id/epp_code` — `{ "authcode": "..." }`. (GET, but requires `domains:write`.) `422 server_transfer_prohibited`; `422 authcode_unavailable` if the TLD hides authcodes; `502 authcode_unavailable` on registrar failure.
- `POST .../:id/force_sync` — re-sync from registrar; returns show + `changed[]`.
- `POST .../:id/transfer_out` — `{ "decision": "approve"|"reject" }`. `422 no_pending_transfer_out`; `422 invalid_decision`.
- `POST .../:id/registrant_change` — **billable** registrant change placed as an **order** (the paid counterpart to `PATCH .../holder` with `action_mode: change`). **OAuth-blocked**; requires a user credential with order-create permission (system key → `401 user_required`; user lacking order-create → `403 forbidden`). Body: exactly one of `source_domain_contact_id` (Integer, an owned contact) **or** `new_contact` (object requiring `first_name, last_name, country, email, phone`; optional `organization, street_address, post_code, city, state, extra_properties`). Returns **`202`** with the order/cart envelope (poll `/api/orders/:id`). Errors: `403 trial_account`; `409 registration_busy`; `422` `source_contact_not_found` (note: **422** here, vs 404 on `/holder`) / `contact_invalid` (with `violations`) / `no_registrant_change_price` / `cart_pay_failed`.
- `POST .../:id/push_transfer` — `{ "recipient": "REG-IDS" }`. Async-capable.
- `POST .../:id/resend_contact_verification` — `{ "status": "queued" }`.

#### Domain Registration Hosts (glue records)

**Base route:** `/api/domain_registrations/:domain_registration_id/hosts`. Route param is `:host_name`.
- `GET .../hosts` — `{ "hosts": [ { "host_name", "addresses": [ { "address", "version" } ] } ] }`.
- `POST .../hosts` — `{ "host_name": "ns1.example.com", "addresses": [ { "address": "203.0.113.10" } ] }`. **`201`**.
- `PATCH .../hosts/:host_name` — replace addresses. `200`.
- `DELETE .../hosts/:host_name` — `204`.

#### Domain Registration Processes

**Base route:** `/api/domain_registrations/:domain_registration_id/processes` — poll these after a 202.
- `GET .../processes` — `{ "processes": [ ... ] }` (newest first).
- `GET .../processes/:id` — `{ "process": {...}, "log": [...] }`. `404` if the process doesn't belong to the registration.
- `POST .../processes/:id/resend` — resume a suspended process. `{ "status": "queued" }`.
- `DELETE .../processes/:id/cancel` — `{ "status": "cancelled" }`.
