# Domains & Domain Registration

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Domains

**Base route:** `/api/domains` — scopes `domains:read`. (Manages WordPress site hostnames — distinct from [Domain Registration](#domain-registration).) For a user-scoped credential, domains of a **suspended workspace** are left out of the list and query results and answer **`404`** by id.

#### GET /api/domains
List domains. Returns `{ "domains": [ ... ] }`. **Paginated** — `page` and `per_page` (default `50`, max `100`).

#### GET /api/domains/:id
View one domain. Returns a **single object** (not an array):

```json
{
  "domain": {
    "id": "<guid>", "hostname": "example.com",
    "created_at": "...", "updated_at": "...",
    "site_id": "<guid>", "site_pending_delete": false,
    "account_id": "<guid>",
    "dns_zone": { ... }, "dns_zone_records": [ ... ]
  }
}
```

- `site_pending_delete` is emitted alongside `site_id`: `true` when the attached site is soft-deleted (pending purge), `null` when no site is attached.
- **`dns_zone` is explicitly `null`** when the domain has no zone — the key is always present, so test its value rather than its presence.

#### POST /api/domains/query
Search domains by **substring** anywhere in the hostname. Renders the same shape as `index` but is **not paginated** — every match comes back in one response.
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

#### GET /api/domains/contact_requirements — registry contact requirements
`GET /api/domains/contact_requirements?domains[]=example.es&domains[]=example.it` — the registry-specific contact information the given domains need, so you can collect it before registering. Scope `domains:read`. `domains` is 1 to 50 domain names (`400` `domains_required` when missing or empty; `400` `too_many_domains` above 50).

```json
{
  "domains": [ { "domain": "example.es", "tld": "es", "supported": true, "registry": "<registry>",
      "requires_contact_validation": false,
      "contact_fields": { "<field>": { "required": true, "allowed": true } },
      "extra_properties": [ { "name": "<name>", "label": "...", "mandatory": true,
          "values": [ { "value": "...", "label": "..." } ] } ] },
    { "domain": "example.xyz", "supported": false, "code": "unsupported_tld" } ],
  "combined": [ { "key": "<name>", "name": "<name>", "label": "...", "mandatory": true,
      "extensions": [ ".es" ], "values": [ { "value": "...", "label": "..." } ], "registry": "<registry>" } ]
}
```

- `supported: false` (with `code: "unsupported_tld"`) means CloudPress does not sell the TLD; the remaining fields are then omitted. `contact_fields` maps a field name to `{ required, allowed }`. `values` is `[]` for a free-text property.
- Use the `name` values from `extra_properties` as the keys of `extra_properties` when you create a contact or order a domain. When two registries use the same name with different meanings, `combined` lists it once per registry with a scoped `key` (`name@registry`), which you may submit instead of the bare name. A key that does not belong to the TLD being registered is not sent and comes back in `ignored_extra_properties` on the write response.

---

### Domain Registration

> **Registrar feature** — registering, transferring, and managing TLD registrations (distinct from `/api/domains`, which manages site hostnames). **Gated by the `domain-registration` feature flag** — when off, every endpoint below returns **`503`** `{"errors":[...],"code":"feature_disabled"}`. Scopes `domains:read` / `domains:write`. All require an account context (`X-Auth-Account` / `400` if missing). Mutations require `can_edit` — **with three exceptions that need a billing role instead** (`403` `billing_permission_required` for a user without one; a system key passes): `GET .../:id/epp_code` (the transfer authcode), `POST .../:id/transfer_out` (approve or reject) and `POST .../:id/push_transfer`. Those three also refuse with `422` `renewal_unpaid` when the domain has an unpaid renewal or first-term invoice, see below. Registrar operations may be async (202 + `pending_process`).

#### Domain Contacts

**Base route:** `/api/domain_contacts`. `:id` is the numeric contact ID. Contact object:
```json
{ "id": 42, "handle": "<registrar-assigned>", "first_name": "Jane", "last_name": "Doe",
  "organization": "Acme Inc", "street_address": "1 Main St", "post_code": "10001", "city": "New York",
  "state": "NY", "country": "US", "email": "jane@example.com", "phone": "+1.2125551234",
  "extra_properties": {}, "validations": [], "split_from_id": null, "created_at": "...", "updated_at": "..." }
```
`handle` is generated at create time and is read-only. Its shape is `<registrar customer handle>-<first name>-<last name>-<6 hex chars>` with non-alphanumerics stripped from the names, truncated to 40 characters — never a fixed prefix like `CONTACT-`, so don't parse or construct it.
- `GET /api/domain_contacts` — list (optional `q`). Scope `domains:read`.
- `GET /api/domain_contacts/:id` — view.
- `POST /api/domain_contacts` — create (registrar + local). **`201`**. Body: `tld_id` or `tld_name`, plus `domain_contact.{first_name,last_name,organization,street_address,post_code,city,state,country,email,phone,extra_properties}`. `country` is ISO-2; `phone` is E.164 `+CC.NUMBER`, but a national number such as `0612345678` is converted using `country` (`+31612345678` is also accepted); a number that cannot be converted fails validation with `422`. Unknown TLD → **`404`** `tld_not_found`. When `extra_properties` was submitted, the response also carries `ignored_extra_properties` (`Array<String>`): keys that do not belong to the TLD's registry and were not sent (see [contact requirements](#get-apidomainscontactrequirements--registry-contact-requirements)). An `extra_properties` value the TLD's registry does not allow is **`422`** `extra_property_invalid` with `violations` — each `{ name, label, value, tld, kind, property, message }` plus `allowed` (kind `values`) or `example` (kind `format`, a corrected value to retype); kind `registry` means the registry itself refused the value after the contact was created (nothing is kept, and `message` carries its reason).
  **Required:** at least one of `first_name` / `last_name` (a single-word name may go in either), plus `street_address`, `post_code`, `city`, `country`, `email`, `phone`. **Optional: `organization` and `state` — those two only**; everything else in that list is validated for presence and a missing one comes back as `422`. An individual TLD can require further fields (delivered through `extra_properties`) on top of these.
- `PATCH /api/domain_contacts/:id` — update; may split if some domains reject. `200` or `202` (`pending_process`). Also accepts `domain_contact.phone_confirmed` (Boolean `true`): it confirms that the contact's phone number (after any phone change in the same request) is correct, so an order that uses the contact is not refused with `contact_phone_invalid`; with no other field it only confirms, and a later phone change asks again. `ignored_extra_properties` and `extra_property_invalid` apply as on create. No resolvable TLD context → **`422`** `tld_not_found` — note the status differs from create, where the same code is a `404`.
- `DELETE /api/domain_contacts/:id` — only if unused; orphan contacts need `tld_id`/`tld_name` (else `422 tld_required_for_orphan`). `204`. In use → `422 contact_in_use`.
- `POST /api/domain_contacts/:id/resend_verification` — `{ "status": "queued" }`.
- Create, update and resend-verification failures return `422` `{ "errors": [...] }`; when the failure has a code it is added as `code` (for example `domain_import_held`, see [Held registrations](#held-registrations), or `extra_property_invalid`, which adds `violations`). Resend-verification also answers `422` `verification_not_applicable` (the TLD needs no validation), `422` `contact_not_in_use`, `422` `contact_already_verified`, and **`429`** `rate_limited` (one resend per contact per 10 minutes).

#### Domain Registrations

**Base route:** `/api/domain_registrations`. `:id` is the registration **guid**.

The canonical object includes `id, name, status, expires_at, auto_renew, locked, privacy_protect, dnssec_enabled, server_transfer_prohibited, local_contact_active, cancellation_deadline_at, within_cancellation_window, opt_out_deadline_at, renewal_invoice_on, auto_renew_enable_blocked, renew_now_available, nameservers, tld{id,name,registrar}, owner_contact, admin_contact, tech_contact, billing_contact, pending_async, rtr_process_id, rtr_process_status, transfer_out_pending, push_transfer_pending, subscription_id, feature_flags{...}, fees{...}, created_at, updated_at`. `fees` is **omitted** (the key is absent, not `null`, which means no fee applies) for a user without billing-view rights on the workspace. `cancellation_deadline_at` (timestamp) and `within_cancellation_window` (Boolean) are the **only** way to predict a `422 cancellation_window_passed` before issuing a cancellation — read them from a fresh `show` rather than assuming.

The renewal fields: `opt_out_deadline_at` (timestamp) is the deadline for turning auto-renew **off with the coming term refunded or credited** — usually equal to `cancellation_deadline_at`, but it can be earlier: turning auto-renew off after it is still allowed until `cancellation_deadline_at`, but refunds nothing (`scenario: "late_cancel"`). `renewal_invoice_on` is the date this cycle's renewal is invoiced, or `null` without an expiry or billing plan. `auto_renew_enable_blocked` (Boolean) is `true` when turning auto-renew **on** would be refused (see `renewal_due` below). `renew_now_available` (Boolean) is `true` when [`POST .../:id/renew_now`](#domain-registrations) can be called.

**`409 registration_busy` does not cover every mutation.** While a registrar process is in flight the guard rejects exactly `PATCH :id`, `nameservers`, `lock`, `privacy`, `dnssec`, `holder`, `contacts`, `push_transfer`, `registrant_change` — **and all three `.../hosts` mutations** (`POST`, `PATCH`, `DELETE`), which is easy to miss because the hosts endpoints are documented separately below. It deliberately does **not** cover `force_sync`, `transfer_out`, `resend_contact_verification` or `renew_now`; those stay callable mid-process. Body: `{"errors":[...],"code":"registration_busy","pending_process_id":<id>}`.

- `GET /api/domain_registrations` — list (optional `q`). Scope `domains:read`.
- `GET /api/domain_registrations/:id` — show (+ `dns_zone`, `linked_site`, `transfer_out` when applicable).
- `POST /api/domain_registrations/check` — availability for `{ "domain": "example.com" }`. Returns `domain`, `available`, `premium`, `owned_by_account`, `reason`, **`price`**, `transfer_price`.
  > **The registration price comes back as `price`, not `create_price`.** `create_price` is only the internal name; it is renamed on the way out. A client reading `create_price` gets `undefined` on every call. `transfer_price` keeps its name.

  Both price fields are `{"amount_cents": <integer>, "currency": "<ISO-4217, upper-case>"}`, or **`null`** when the caller's billing plan has no orderable price for that role. `available` is `true` only when the registrar reports the domain free **and** a registration `price` exists — a genuinely unregistered domain your plan cannot sell still reports `available: false`. Errors: `422` `missing_domain`/`invalid_domain`/`unknown_tld`; `502` `registrar_unavailable`. (To register/transfer, place an order via `POST /api/orders/domain`.)
- `POST /api/domain_registrations/suggestions` — alternates for `{ "domain": "..." }`. Errors: `422` `missing_domain`; `503` `missing_api_key`; `502` `registrar_unavailable`.
- `PATCH /api/domain_registrations/:id` — `{ "domain_registration": { "auto_renew": true } }`. `auto_renew` is the only supported field; a non-boolean value → `422 invalid_param`, and a body with no supported field → `400 no_op`. A user without a billing role on the workspace gets **`403`** `billing_permission_required`. Returns show + `scenario` + `settlement`.
  - `scenario` is one of `enabled`, `clean_cancel`, `refund_cancel`, `late_cancel`, `already_off`. `already_off` is a `200` for turning auto-renew off when it is already off and this cycle already has its opt-out: nothing changes and `settlement` is `null`.
  - **Turning auto-renew off** before `opt_out_deadline_at` starts a refund for the coming year: **refunded** if the renewal invoice was paid, **credited** if it was unpaid, automatically or after a review. `settlement` reports where it stands: `{ "status", "refund", "refund_cents", "credit_cents", "currency", "waiting" }`. `status` is one of `pending`, `admin_review`, `approved`, `failed`, `missed`, `settled`, `followup`, `rejected`, `aborted_registrar`, `canceled_by_enable`; `refund` is `refunded`, `credited`, `voided`, `pending`, `under_review` or `none`; `refund_cents` / `credit_cents` are the settled amounts, or an estimate while the refund is open; `waiting` is `payment` (a bank debit is still clearing), `finalize` (the renewal invoice is still being issued) or `null`. `settlement` is `null` when no refund was started (a late cancel, for example). The refund may complete after the response, so re-`show` to see the final state.
  - **Turning auto-renew on** while a refund has moved no money cancels it: `settlement` is `{ "status": "canceled_by_enable" }` and the renewal invoice stays paid, or stays due if unpaid; otherwise `settlement` is `null`. Once money has moved, enabling is refused and the way back is `renew_now`.
  - Errors (all `422` with a `code`): `cancellation_window_passed` (disabling after the registry deadline); `auto_renew_settlement_in_progress` (a refund for this renewal is being processed — retry once it completes); `renew_now_payment_processing` (a Renew now payment is still clearing); `renewal_due` (enabling, when the renewal invoice date has passed and nothing bills it — use `renew_now`; see `auto_renew_enable_blocked`); `renewal_price_missing` (no renewal price is configured for the domain); `auto_renew_dunning_locked` (an unpaid invoice locks auto-renew off); `auto_renew_dispute_locked` (enabling, while a disputed payment locks auto-renew off until the dispute is restored); `auto_renew_update_failed` (any other failure that names no code).
- `PATCH .../:id/nameservers` — `{ "nameservers": [...] }`. Async-capable. Empty list → `422 nameservers_required`.
- `PATCH .../:id/lock` — `{ "locked": true }`. Async-capable. `422 lock_unsupported` if the TLD can't lock; `422 server_transfer_prohibited` if a server-transfer-prohibited lock is set.
- `PATCH .../:id/privacy` — `{ "privacy_protect": true }`. Async-capable. `422 privacy_unsupported` if the TLD has no WHOIS privacy. The fee gate fires **only when enabling** on a metered TLD → **`402 payment_required`** (with `price` whose `role` is `privacy`, plus `portal_url`); disabling is always free.
- `PATCH .../:id/dnssec` — `{ "mode": "enable"|"disable"|"add_keys", "key_data": [ { "flags", "algorithm", "publicKey" } ] }`. `422 invalid_mode` for an unknown mode; `422 dnssec_no_keys` when keys are required but absent.
- `PATCH .../:id/holder` — **in-place** registrant edit/change; `holder_contact.action_mode` = `edit_current`|`change`. The fee gate fires **only on `change`** on a metered TLD → `402 payment_required` (price `role` = `registrant_change`). `404 source_contact_not_found` if `source_domain_contact_id` resolves to nothing; `409 reverification_required` when validated fields change without `confirm_reverification: "1"`; `422 invalid_param` when `new_contact` is not an object; `422 extra_property_invalid` (with `violations`, as on [contact create](#domain-contacts)) when an `extra_properties` value is not allowed by the TLD's registry. When `extra_properties` was submitted, a successful response also carries `ignored_extra_properties` (`Array<String>`). For a **billable** registrant change placed as an order, use `POST .../:id/registrant_change` (below).
- `PATCH .../:id/contacts` — set the admin and tech role contacts. The billing role is not settable: the registry billing contact is always the owner. `billing_contact`, `billing_new_contact` and `billing_source_domain_contact_id` are accepted but ignored, and the response lists them in `ignored_fields` (an array of the ignored parameter names; the key is **absent** when nothing was ignored). When an admin or tech contact changes, the billing contact is set to the owner in the same registry write; a request carrying only billing fields writes nothing. Each role is independently optional; an omitted role is left unchanged. The holder/registrant is **not** settable here — use `/holder`. For each role you do send, `{role}_contact.source` picks the mode, and two of the three modes need a **companion top-level param**:

  | `{role}_contact.source` | Companion param | Notes |
  |---|---|---|
  | `same_as_owner` | — | Reuses the registration's owner contact. |
  | `existing` | `{role}_source_domain_contact_id` (Integer) | An existing contact of this account. Without it the mode resolves to nothing and the role is left unset. |
  | `new` | `{role}_new_contact: { ... }` | Same fields as a contact create. |

  Note the naming: the mode lives *inside* `{role}_contact`, but the companion params are siblings of it (`admin_source_domain_contact_id`, `admin_new_contact`, and likewise for `tech`) — not nested under it. Returns `200` (or `202` with `pending_process`). Errors: **`422 owner_contact_missing`** when either role asks for `same_as_owner` on a registration that has no owner contact; `422` with `errors` on registry rejection.
- `GET .../:id/epp_code` — `{ "authcode": "..." }`. (GET, but requires `domains:write`.) Needs a **billing role** on the workspace (`403` `billing_permission_required`) rather than edit rights, and there is **no busy check** — it is callable while a registrar process is in flight. `422 server_transfer_prohibited`; `422 authcode_unavailable` if the TLD hides authcodes; `422 renewal_unpaid` (below); `502 authcode_unavailable` on registrar failure.
- `POST .../:id/force_sync` — re-sync from registrar; returns show + `changed[]`.
- `POST .../:id/transfer_out` — `{ "decision": "approve"|"reject" }`. Needs a billing role (`403` `billing_permission_required`). `422 no_pending_transfer_out`; `422 invalid_decision`; `approve` can also be refused with `422 renewal_unpaid` (below) — a `reject` never is.
- `POST .../:id/renew_now` — **Renew now.** Returns a payable invoice for the domain's current renewal. Scope `domains:write`; requires `can_edit` and a billing role on the workspace (otherwise **`403`** `billing_permission_required`). Offered only while `renew_now_available` is `true` on the registration. Success is `200`:
  ```json
  { "outcome": "pay_first", "payable_url": "https://...", "invoice_id": "in_..." }
  ```
  `outcome` is `pay_first` (the domain is renewed at the registry only **after the invoice at `payable_url` is paid**; calling again returns the same open invoice) or `postpay` (the renewal runs now and is charged on the next invoice; `payable_url` is `null`). `payable_url` is a link to the invoice's payment page in the CloudPress dashboard, or `null`; `invoice_id` is the invoice's Stripe id, or `null`. All errors are `422` with a `code`: `recovery_wrong_phase` (Renew now is not available for this domain right now, including while a refund for the renewal is in progress); `renewal_term_cap` (a registration can run at most 10 years ahead); `renewal_payment_processing` (a payment on the open renewal or Renew now invoice is still processing, for example a bank debit settling — retry once it has cleared or failed); `recovery_payment_received` (the Renew now invoice is already paid); `renew_now_failed` (the invoice could not be created, including when the domain's price cannot be billed); `auto_renew_dispute_locked` (a disputed payment for this domain locks it; Renew now stays refused until the dispute is resolved and support restores it); `recovery_in_progress` (a post-pay renewal of this cycle is already under way and is charged on the next invoice; `payable_url` is present when that invoice is open for payment); `renew_now_payment_received` (a Renew now payment for this renewal is already received; support finishes the renewal and no second charge is taken); `recovery_payer_busy` (another billing action for the same payer is running; retry); `renewal_in_progress` (a renewal is being carried out right now, or the cycle's invoice is paid and the registry renewal is pending); `recovery_transfer_pending` (a renewal that would be charged later is refused while a transfer away from CloudPress is pending). A refusal can carry `payable_url` when an open invoice exists to pay. Not covered by the `409 registration_busy` guard.
- `POST .../:id/registrant_change` — **billable** registrant change placed as an **order** (the paid counterpart to `PATCH .../holder` with `action_mode: change`). **OAuth-blocked**; requires a user credential with order-create permission (system key → `401 user_required`; user lacking order-create → `403 forbidden`; user lacking billing permission on the workspace → `403 billing_permission_required`, nothing created or charged). Body: `source_domain_contact_id` (Integer, an owned contact) **or** `new_contact` (object requiring `country`, `email`, `phone` and at least one of `first_name` / `last_name`; optional `organization, street_address, post_code, city, state, extra_properties`). `phone` may be a national number, converted using `country`.

  "One or the other" is a convention, **not an enforced constraint**: sending *both* silently uses `source_domain_contact_id` and ignores `new_contact` entirely, and sending *neither* is not reported as "pick one" — it falls through to the new-contact path and returns `422 contact_invalid` listing the required fields as missing. Send exactly one and check which branch the error came from.

  Returns **`202`** with the order/cart envelope; when `new_contact.extra_properties` was submitted, it also carries `ignored_extra_properties` (`Array<String>`): keys that do not belong to the TLD's registry and were not sent. **Poll `cart.poll_url`, not the orders.** `cart.poll_url` is always present; `orders[]` can be **empty** at the 202 — on the Stripe payment path the order does not exist yet — so a client that only follows `orders[].poll_url` is left with nothing to poll. Errors: `403 trial_account`; `409 registration_busy`; `403` `email_unverified` (the acting user's email address is not verified; nothing created or charged); `422` `source_contact_not_found` (note: **422** here, vs 404 on `/holder`) / `contact_invalid` (missing required fields, or a registry rejection with `violations`; also, with `violations`, an `extra_properties` value the TLD's registry does not allow, in which case nothing is sent to the registry) / `no_registrant_change_price` / `cart_pay_failed`, or one of the pay-time refusals `prices_changed` / `resize_cart_mixed` / `reprice_failed` (see [Payment lanes and refusal codes](endpoints-orders.md#payment-lanes-and-refusal-codes)).

  How the order is paid is decided per order, so a client should not assume a lane; read `payment` / `billing` in the response. Payment-lane refusals use the same codes as [`POST /api/orders/domain`](endpoints-orders.md#orders): `400 no_default_payment_method` (billing account not ready to charge); and, when the order is invoiced rather than charged, `400 billing_details_incomplete`, `422 outstanding_balance_exceeded` (body adds `outstanding_cents`, `limit_cents`, `currency`; nothing written), `422 bank_transfer_refused`, `403 billing_permission_required`, `409 bank_transfer_in_progress`, `409 bank_transfer_busy` (retry in a few seconds) and `422 bank_transfer_failed` (the order stopped after its invoice was written at Stripe — **do not retry**; support completes it). Whatever the lane, it can also return the post-pay refusals in [Payment lanes and refusal codes](endpoints-orders.md#payment-lanes-and-refusal-codes), including the four blocked refusals `422 postpay_pay_open_invoices` / `postpay_contact_support` / `postpay_payment_in_progress` / `postpay_add_payment_method` (nothing written).
- `POST .../:id/push_transfer` — `{ "recipient": "REG-IDS" }`. Async-capable. Needs a billing role (`403` `billing_permission_required`); can be refused with `422 renewal_unpaid`.

  **`422 renewal_unpaid`** — the authcode, an approved transfer-out and a push transfer are refused while the domain has an unpaid invoice that blocks leaving: body `{"errors":[...],"code":"renewal_unpaid","reason":"<reason>"}` with `reason` one of `registry_renewed_unpaid` (the registry already renewed a cycle whose invoice is unpaid), `recovery_postpay_unpaid` (a Renew now or restore charged later is not yet paid) or `first_term_unpaid` (the invoice for the registration or transfer-in is unpaid). Pay the invoice and retry.
- `POST .../:id/resend_contact_verification` — `{ "status": "queued" }`. Errors: `422` `verification_not_applicable` (the TLD needs no validation, or there is no owner contact), `422` `contact_already_verified`, **`429`** `rate_limited` (one resend per contact per 10 minutes), `422` on a registrar rejection.

#### Domain Registration Hosts (glue records)

**Base route:** `/api/domain_registrations/:domain_registration_id/hosts`. Route param is `:host_name`. The three mutations here require `can_edit` and are **covered by the `409 registration_busy` guard** — a host change fails while any registrar process is in flight on the parent registration, exactly like the registration-level mutations. They are also refused with `422 domain_import_held` while the registration is held (below).
- `GET .../hosts` — `{ "hosts": [ { "host_name", "addresses": [ { "address", "version" } ] } ] }`.
- `POST .../hosts` — `{ "host_name": "ns1.example.com", "addresses": [ { "address": "203.0.113.10" } ] }`. **`201`**.
- `PATCH .../hosts/:host_name` — replace addresses. `200`.
- `DELETE .../hosts/:host_name` — `204`.

#### Domain Registration Processes

**Base route:** `/api/domain_registrations/:domain_registration_id/processes` — poll these after a 202.
- `GET .../processes` — `{ "processes": [ ... ] }` (newest first).
- `GET .../processes/:id` — `{ "process": {...}, "log": [...] }`. `404` if the process doesn't belong to the registration; `502 process_unavailable` if the registrar cannot be reached or does not return the process.
- `POST .../processes/:id/resend` — resume a suspended process. `{ "status": "queued" }`.
- `DELETE .../processes/:id/cancel` — `{ "status": "cancelled" }`.

#### Held registrations

A registration can be placed under a temporary hold. While it is held, reads (`GET` on the registration, its hosts and its processes) work normally, but every change is refused with **`422`** `{"errors":[...],"code":"domain_import_held"}`: all the mutating `PATCH`/`POST` actions above (including `force_sync`, `renew_now` and `registrant_change`), `GET .../:id/epp_code`, the three `.../hosts` mutations, and `.../processes/:id/resend` and `.../cancel`. The same code can appear on a domain-contact create/update/resend-verification failure. The hold is lifted by CloudPress, not through the API — there is nothing for the client to call; re-`show` later and retry.
