# cPanel Hosting

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

cPanel hosting accounts are a separate product from WordPress sites: a cPanel account
with its own control panel, domains and mailboxes, billed through the same order and
checkout flow as sites. All routes below **require `X-Auth-Account`**
(absent → **`400`** `{"errors":["Missing X-Auth-Account"],"code":"missing_account"}`).

**Availability gate.** cPanel hosting is limited to workspaces that are already
cPanel customers. Every endpoint here returns **`403`**
`{"errors":["cPanel hosting isn't available for this workspace."],"code":"cpanel_not_enabled"}`
for a workspace that is not, and **`503`** `{"errors":[...],"code":"cpanel_unavailable"}`
when the hosting platform cannot be reached (also used when an account read fails).
`cpanel_not_enabled` is not retryable.

**`cpanel_unavailable` is not reliably retryable**, despite the `503`. The identical
code and body are returned both when the hosting platform is genuinely unreachable
(transient — a retry may succeed) **and** when cPanel is simply not configured on the
deployment at all (permanent — a retry never will). The two are indistinguishable from
the response, so bound your retries instead of looping indefinitely.

**OAuth reach.** `cpanel:read` reaches the two reads (`GET /api/cpanel_accounts`,
`GET /api/cpanel_accounts/:username`) and the domain **list**. There is **no
`cpanel:write` scope**: every write here is OAuth-blocked and needs a session or
API-key credential (**`403`** `{"error":"insufficient_scope","error_description":"endpoint not available via OAuth"}`).
A system account-bearer key (no user) is rejected on writes with **`401`** `user_required`.
That api_key/session requirement is deliberate — these endpoints move money or hand
over full control of the hosting account, and the API has no step-up auth, so a
first-class credential plus a role check stands in for the portal's re-authentication
prompt.

**Reads do not require a user.** The `user_required` rule is scoped to the writes
only, so a **system account-bearer key with no user attached can call both reads and
the domain list** — `GET /api/cpanel_accounts`, `GET /api/cpanel_accounts/:username`
and `GET .../domains`. The asymmetry is deliberate: making a cPanel account's domain
list stricter than the account record itself would serve no purpose. Unattended
inventory and reconciliation jobs can therefore run on a system key; only the writes
need a real user.

**Role gates** are evaluated on the account that **owns** the cPanel account, not on
`X-Auth-Account` — a user who manages billing in one workspace but is view-only in
another cannot mutate the other's hosting. Failure is **`403`**
`{"errors":["Not Authorized"],"code":"not_authorized"}`.

| Operation | Required on the owning account |
|---|---|
| Order, resize, add/change/remove a domain | A billing role on the owning workspace, or on the workspace that pays for it |
| Cancel, purge | Site-lifecycle role (members only — non-member staff excluded) |
| Change password, create a control-panel session | `can_edit` |

**One exception — Order.** `POST /api/cpanel_accounts` has no cPanel account to own it
yet, so its `billing` check falls back to the workspace named by **`X-Auth-Account`**.
Every other operation in the table resolves the owning account from the existing
account first and only falls back when it cannot.

**Not-found is `404` for both unknown and unauthorized usernames** —
`{"errors":["cPanel account not found."],"code":"account_not_found"}` — deliberately,
so the endpoint cannot be used to probe which usernames exist elsewhere on the
platform.

**Trial workspaces** are refused with **`403`** `trial_account`. The API-wide trial gate
applies to every endpoint here, reads and cancel included; the account order and
resize and every nested write (password, purge, session, domain add/change/remove)
also check it themselves.

---

### cPanel Accounts

**Base route:** `/api/cpanel_accounts` — the `:username` segment is the cPanel
username, constrained to letters, digits, underscores and dots (`[A-Za-z0-9_.]+`). Reads scope `cpanel:read`; writes OAuth-blocked.

#### GET /api/cpanel_accounts — list accounts

Query params: `page`, `per_page` (default `50`, max `100`), and `q`.

`q` matches (case-insensitively, as a substring) the **username**, the **server**
hostname, the account's **main domain**, and its **alias / add-on** domains. Mail-only
accounts are searched the same way.
**Subdomains are not searched** — rows the hosting server types as `main` or `sub` are
excluded from the domain-match branch, so searching for `shop.example.com` will not
find it as a subdomain.

The response carries **no pagination metadata at all** — no total, no page count, no
next-page link, just the `cpanel_accounts` array.

**Do not page until the array comes back empty.** Because `provisioning` and
`unavailable` rows are appended to every page (see below), a page past the end of the
real results still returns those rows rather than an empty array — a naive "loop until
empty" never terminates while any account is provisioning or unavailable. Stop when a
page returns no rows you have not already seen.

```json
{
  "cpanel_accounts": [
    {
      "username": "acme123",
      "kind": "hosting",
      "primary_domain": "example.com",
      "package": { "code": "M", "key": "basic", "label": "Basic" },
      "disk": { "used_mb": 2048, "quota_mb": 10240 },
      "server": "web12.example.net",
      "mailbox_count": 4,
      "addon_domain_count": 1,
      "state": "active",
      "delete_scheduled_at": null,
      "subscription": { "id": "<guid>", "status": "active", "term": "monthly" },
      "account": { "id": "<guid>", "name": "Acme" }
    }
  ]
}
```

| Field | Type | Notes |
|-------|------|-------|
| `username` | String | The cPanel username — the `:username` path segment for every other endpoint here. |
| `kind` | String | `hosting` or `mail_only`. **Present only on live account rows** — `provisioning` and `unavailable` rows do not carry it. See *Mail-only accounts* below. |
| `primary_domain` | String / null | The account's main domain. |
| `package` | Object | `{ code, key, label }` — the **live** package on the hosting server. `code` is the raw server-side code — `S`/`M`/`L`/`XL` for catalog packages, but whatever the server reports otherwise — and `key` the catalog key (`mini`/`basic`/`pro`/`max`). **All three sub-fields are nullable** — see below. |
| `local_package` | String | **Present only** while the package CloudPress last provisioned disagrees with the hosting server's cached account list, **in either direction** (see below). Absent otherwise; do not treat its absence as an error, and do not use it as a resize-completion signal (poll the order for that). |
| `disk` | Object | `{ used_mb, quota_mb }`. Both are `null` on `provisioning` and `unavailable` rows. |
| `server` | String / null | Normalized hostname of the server holding the account. |
| `mailbox_count` | Integer / null | `null` on live rows while the count is not available yet (list and view alike); `0` on `provisioning` and `unavailable` rows. |
| `addon_domain_count` | Integer | |
| `state` | String | `active`, `provisioning`, `unavailable`, `dunning_suspended`, `admin_suspended`, or `pending_deletion`. `pending_deletion` wins over both suspension states — it is terminal and changes which operations are possible. `unavailable` is described below. |
| `delete_scheduled_at` | String (ISO 8601) / null | The frozen purge date once cancelled; `null` while live. |
| `subscription` | Object / null | `{ id, status, term }`. Emitted as an explicit **`null`** when the account has none — present-but-null, not omitted. |
| `account` | Object | `{ id, name }` — the owning account. **Omitted entirely** when there is no local link, or the link has no account — **absent, not `null`**. See below. |

**`account` can be missing, and that is a supported state.** It is emitted only when a
local link exists *and* that link has an account. A workspace authorized by cPanel
customer id alone holds accounts with no local link at all, and those rows carry no
`account` key. Note the deliberate contrast with `subscription` in the same row, which
*is* emitted as an explicit `null`: the two absences are encoded differently, so
`resp.account.id` raises rather than yielding `null`. Test for the key's presence
before reading through it.

**All three `package` sub-fields are nullable.** `key` is **`null` for any package code
outside the four-entry catalog** — the code path handles that explicitly as a real
case (accounts on packages outside the catalog), so treat a null `key` as
normal data, not an error, and key your own logic on `code` when you need to round-trip
an unknown package. `label` falls back to the raw code and is `null` only when that is
empty too; `code` is `null` when the hosting server reports no package at all.

**`local_package` is emitted on *any* disagreement**, not only the mirror-lag case. It
appears whenever the package CloudPress last provisioned differs from the hosting server's
cached account list in either direction — including an out-of-band package change made on the hosting
server that the cached list has *already* caught up with, where the stale value is
CloudPress's own. It is also never emitted on `provisioning` rows, which have no live
live value to disagree with.

- A just-ordered account appears with `state: "provisioning"` and the
  hosting-server fields (`disk.used_mb`, `disk.quota_mb`, `server`) null and the
  counters `0`, so a client that just POSTed can find its account before the hosting
  server's account list refreshes.
- **`state: "unavailable"`** rows are accounts that belong to the workspace but whose
  account cannot be read right now (its server did not answer) or cannot be matched to
  exactly one server (for example, the username is found on several). They are shaped
  like `provisioning` rows — hosting-server fields null or `0`, no `kind` — and nothing live is shown for
  them. They are filtered by `q` on the username only. Operations addressed to such a
  username are refused: an authorized caller gets **`503`** `cpanel_unavailable`, anyone
  else **`404`** `account_not_found`.
- **Those `provisioning` rows (and the `unavailable` rows) are appended to *every*
  page.** They come from separate queries that are not paginated and are concatenated
  onto the end of each page's array; `provisioning` rows are not filtered by `q`. A
  client paging through the list receives **the same rows repeated on every page** —
  de-duplicate on `username` rather than accumulating pages blindly.
- **Mail-only accounts are listed** alongside hosting accounts — see below.

#### Mail-only accounts

A workspace can hold mail-only accounts (`kind: "mail_only"`) next to its hosting
accounts. They appear in the list and in `GET /api/cpanel_accounts/:username`. A
mail-only row has no hosting package, so `package` sub-fields are `null` and `disk`
figures `0` unless the record carries them; mailbox and domain counts and `state` work
as for hosting accounts. What a mail-only account supports:

| Operation | Mail-only account |
|---|---|
| View, list | Yes |
| Cancel (`DELETE`), purge | Yes |
| Resize (`PATCH`) | **`422`** `resize_not_supported` — only cancellation is available. |
| Password, session, domains (list, add, change, remove) | **`404`** `account_not_found` — these endpoints address hosting accounts only. |

**Codes:** `400` `missing_account`, `403` `cpanel_not_enabled`, `503` `cpanel_unavailable`.

```bash
curl -H "Authorization: Bearer $CLOUDPRESS_TOKEN" -H "X-Auth-Account: $ACCOUNT_ID" \
  "https://my.cloudpress.com/api/cpanel_accounts?q=example.com"
```

#### GET /api/cpanel_accounts/:username — view one account

The same object as the list, under a `cpanel_account` key.

**Codes:** `400` `missing_account`, `403` `cpanel_not_enabled`, `404` `account_not_found`, `503` `cpanel_unavailable`.

A username the platform cannot resolve to exactly one account answers `503`
`cpanel_unavailable` to an authorized caller and `404` `account_not_found` to anyone
else (see `unavailable` above).

This read is deliberately **not** blocked while the account is suspended or pending
deletion — a client can always still see why an account is locked.

#### POST /api/cpanel_accounts — order an account. Returns **`202`**.

Places an order through the same cart and checkout flow as sites and provisions
asynchronously. **OAuth-blocked.** How the order is paid is decided per order from the
billing account's setup — do not assume a particular payment method or lane. Read
`payment` (and `billing`, when present) in the response; see [Carts](endpoints-orders.md#carts).

```json
{ "package": "basic", "term": "monthly", "domain": "example.com",
  "callback": { "url": "https://your-app.com/webhook", "authorization": "Bearer your-secret" } }
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `package` | String | Yes | Catalog key (`mini`/`basic`/`pro`/`max`) or server code (`S`/`M`/`L`/`XL`). |
| `term` | String | No | `monthly` or `annual`; defaults to the workspace's billing term. |
| `domain` | String | No | An existing domain — registered with CloudPress or elsewhere — used as the account's main domain; it does not have to be attached to anything in the workspace. Omit it and the account gets a **temporary domain**: until its main domain is set in the dashboard, adding domains to the account is refused (`422 main_domain_temporary`, see [cPanel Accounts / Domains](#cpanel-accounts--domains)). Registering a new domain in the same cart is not supported here — call `POST /api/orders/domain` first. |
| `callback` | Object | No | Same contract as `POST /api/orders` (`url`, `authorization`). |

**Response — `202 Accepted`**, the same cart envelope as
[`POST /api/orders`](endpoints-orders.md#orders):

```json
{ "status": "accepted",
  "cart":    { "token": "<cart_token>", "status": "...", "rollup_status": "...",
               "poll_url": "https://my.cloudpress.com/api/carts/<token>" },
  "payment": { "status": "...", "method_type": "card", "hosted_invoice_url": "..." },
  "orders":  [ { "id": "<uuid>", "status": "pending",
                 "poll_url": "https://my.cloudpress.com/api/orders/<id>" } ] }
```

The `payment` block varies with how the order is paid: its `status` and its extra fields
(for example `mode`, `invoice_date`, or bank-transfer details) are defined under
[Carts](endpoints-orders.md#carts). A top-level `billing` object (with `mode`,
`invoice_date` and `entries`) is added on orders that are put on the next invoice rather
than charged now. Branch on what the response carries, not on a predicted method.

Both `poll_url` values are **absolute URLs**, not paths — don't prepend your base URL
to them.

`orders` is **empty** during the async window on Stripe-billed plans (the order is
minted once the charge settles) — poll `cart.poll_url`. Branch on the envelope, not on
the HTTP status. Where the order is charged to a card, the two cPanel operations differ:
the **order** (`POST`) is a fresh charge, so a decline or 3DS challenge surfaces as
`payment.status: "awaiting_authentication"`; the **resize** (`PATCH`) is a proration and
surfaces the same situation as `processing` with a populated
`payment.hosted_invoice_url`. See [Carts](endpoints-orders.md#carts).

**Codes:** `400` `missing_account` / `unknown_package` / `invalid_term` /
`invalid_domain` / `product_unavailable` / `no_default_payment_method`; `401`
`user_required`; `403` `cpanel_not_enabled` / `trial_account` / `not_authorized` / `email_unverified`; `422`
`no_price_for_plan` / `domain_not_registered` / `domain_in_use` / `domain_dns_zone_exists` / `domain_registered_elsewhere` / `hostname_redirected` /
`cart_add_failed` / `cart_pay_failed`; `503` `cpanel_unavailable` (cPanel is not configured). Payment refusals use
the codes listed under *Payment refusals* below.

`invalid_domain` means `domain` is not a valid domain name; `domain_not_registered`
means it is not registered anywhere; `domain_in_use` means it is already a domain of
a hosting account (the message names the account only when it belongs to your billing
family); `domain_dns_zone_exists` means the name is not available as the main domain of
a new account — choose a different domain; `domain_registered_elsewhere` means the name is
registered by a workspace outside your billing family (nothing is charged); `hostname_redirected` means a domain redirect (any workspace's) uses `domain` or its `www` name — delete the redirect first (nothing is charged).

The `400` `no_default_payment_method` body carries a third key, **`remediation`**,
alongside the usual `errors` and `code` — a human-readable string naming the fix
(adding a default payment method to the billing account). Surface it rather than
writing your own copy:

```json
{ "errors": ["No default payment method configured for the billing account."],
  "code": "no_default_payment_method",
  "remediation": "Add a default payment method to the billing account before creating orders via the API." }
```

#### Payment refusals (order and resize)

Because the payment lane is decided per order, both `POST` and `PATCH` can be refused
before anything is charged or invoiced. The body is `{"errors":[...],"code":"..."}`,
often with a `remediation` string — surface it. The codes below come from the
shared checkout (full meanings, and the `reason` / `invoices` keys of the four `postpay_*`
blocked refusals, in [Payment lanes and refusal codes](endpoints-orders.md#payment-lanes-and-refusal-codes)); other fields (for example
`outstanding_cents`, `limit_cents`, `currency`) may accompany them.

| Code | Status | Meaning |
|---|---|---|
| `billing_details_incomplete` | `400` | The billing account's billing contact lacks address, city or country. |
| `billing_permission_required` | `403` | The workspace must have this placed by a user who manages billing on its billing account. |
| `email_unverified` | `403` | The acting user's email address is not verified; verify it, then retry. A credential with no user is not refused. |
| `prices_changed` | `422` | A price moved since the cart was built; nothing was charged. Repeat the request to pay the new price. |
| `resize_cart_mixed` | `422` | A resize cart that also holds other products; nothing was charged. |
| `reprice_failed` | `422` | The plan change could not be re-priced; nothing was charged. |
| `outstanding_balance_exceeded` | `422` | Open invoices exceed the workspace's limit. |
| `in_flight_limit_exceeded` | `422` | Orders already in flight exceed the limit. |
| `recent_dispute` | `422` | A recent payment dispute blocks the order. |
| `bank_transfer_refused` | `422` | The order cannot be placed by bank transfer right now. |
| `bank_transfer_in_progress` | `409` | An earlier order is still being completed — do not place it again yet. |
| `bank_transfer_busy` | `409` | Retry in a few seconds. |
| `bank_transfer_failed` | `422` | The order was started but could not be completed — do not repeat the request; contact support. |
| `postpay_busy` | `409` | Retry in a few seconds. |
| `postpay_route_changed` | `422` | Retry the request. |
| `payer_in_dunning` | `422` | Pay the workspace's open invoices, then retry. |
| `instant_payment_method_required` | `422` | The paying account needs a card as its default payment method. |
| `postpay_pay_open_invoices` | `422` | Pay the paying account's open invoices first; billing managers also get an `invoices` list. |
| `postpay_contact_support` | `422` | Only support can clear this. |
| `postpay_payment_in_progress` | `422` | An earlier payment is still settling, or the payment method could not be checked — retry in a few minutes. |
| `postpay_add_payment_method` | `422` | The paying account has no saved payment method (resize). |
| `cart_pay_failed` | `422` | The submission failed for another reason; nothing was written. |

#### PATCH /api/cpanel_accounts/:username — resize. Returns **`202`**.

Changes the package and re-prorates billing. **OAuth-blocked.** The billing **term is
never changed by a resize** — the new package is priced on the live subscription's
current term.

```json
{ "package": "pro" }
```

`package` (required) is the only parameter — there is no `term`, `domain` or
`callback` here, so this endpoint never returns `invalid_term`, `invalid_domain`,
`domain_in_use`, `domain_dns_zone_exists` or `domain_registered_elsewhere`. Response is the same cart envelope as
`POST`; see *Payment refusals* above for the refusals both can return. A mail-only
account cannot be resized.

**Codes:** as `POST` for `400` `missing_account` / `unknown_package` /
`product_unavailable` / `no_default_payment_method`, `401` `user_required`, `403`
`cpanel_not_enabled` / `trial_account` / `not_authorized` / `email_unverified`, `422` `no_price_for_plan` /
`cart_add_failed` / `cart_pay_failed`, `503` `cpanel_unavailable`. Plus:

| Code | Status | Meaning |
|---|---|---|
| `service_suspended` | `402` | Suspended for an unpaid invoice. |
| `account_suspended` | `403` | Suspended by staff — contact support. Reported ahead of `service_suspended` when both hold, because the customer cannot clear it themselves. |
| `pending_deletion` | `403` | The account is pending deletion; recover it first. Body carries `delete_scheduled_at`. |
| `account_not_found` | `404` | |
| `resize_not_supported` | `422` | A mail-only account — only cancellation is available. |
| `resize_in_flight` | `409` | An earlier package change is still applying. Wait for it — a retry during the async charge window is refused rather than charged twice. |
| `same_package` | `422` | Already on that package. Matched against **both** the live server package and the last one CloudPress provisioned, so a retry inside the mirror-lag window cannot double-charge. |
| `usage_exceeds_package` | `422` | **Downgrades only.** The target package is smaller than current disk / mailbox / add-on-domain usage. Upgrades are never usage-checked. |
| `no_billing_subscription` | `422` | Stripe-billed plan, but the account has no Stripe-linked subscription to prorate against. |
| `subscription_not_proratable` | `422` | The cart could not be staged as a proration; refused rather than charged as a new purchase. |

#### DELETE /api/cpanel_accounts/:username — cancel. Returns **`202`**.

Soft-delete: stamps the retention window, cancels billing (stopping renewals and
crediting the unused first term), and suspends the account on the hosting server. It
stays recoverable from the control panel until `delete_scheduled_at`.
**OAuth-blocked**; needs the site-lifecycle role.

```json
{ "status": "pending_deletion", "username": "acme123", "delete_scheduled_at": "2026-08-25T00:00:00.000Z" }
```

**Codes:** `400` `missing_account`, `401` `user_required`, `403` `cpanel_not_enabled` /
`not_authorized`, `404`
`account_not_found`, `422` `account_delete_failed`, `503`
`cpanel_unavailable`.

**This call is idempotent.** Repeating it on an account that is already pending
deletion short-circuits and answers with the same `202` body — including the original
`delete_scheduled_at`, which is *not* re-stamped or extended. A retry after a timeout
is safe and will not shorten or lengthen the retention window.

To release the account sooner, see **Purge** below — that is the only path to
immediate destruction, and it requires the account to already be pending deletion, so
one mistaken call can never destroy a live account.

---

### cPanel Accounts / Password

`PATCH /api/cpanel_accounts/:cpanel_account_username/password` — set the account's
own control-panel password. **OAuth-blocked**; needs edit access on the owning workspace, the same as [creating a session](#cpanel-accounts--session) (a billing role is not required). Returns **`200`**.

Note the nested path segment is `:cpanel_account_username`, not `:username`.

```json
{ "password": "<new-password>" }
```

There is no `password_confirmation` — that is a form affordance, not an API contract.
The hosting server enforces its own strength policy.

**Synchronous** — the old password stops working at once. Whether cPanel also tears
down sessions already open under the old password is cPanel's behavior and is **not
guaranteed here**: if you are rotating because a session leaked, do not assume this
call closed it.

```json
{ "status": "changed", "username": "acme123" }
```

**Codes:** `400` `missing_account`, `401` `user_required`, `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized` / `pending_deletion`, `404` `account_not_found`,
`422` `password_blank` / `password_change_failed` (rejected by the server, typically
strength policy), `503` `cpanel_unavailable`.

`pending_deletion` is permanent until a human restores the account — an unattended
rotation job should alert on it, not retry.

---

### cPanel Accounts / Purge

`POST /api/cpanel_accounts/:cpanel_account_username/purge` — **permanent and
irreversible.** Releases the account and its data now rather than at
`delete_scheduled_at`. **OAuth-blocked**; needs the site-lifecycle role. Returns
**`202`**.

The account **must already be pending deletion** — cancel it first with
`DELETE /api/cpanel_accounts/:username`. There is no combined path.

Asynchronous: the removal runs in the background, but the account disappears from
`GET /api/cpanel_accounts` immediately, so its absence from that list is the poll
signal.

```json
{ "status": "purging", "username": "acme123" }
```

**Codes:** `400` `missing_account`, `401` `user_required`, `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized`, `404` `account_not_found`, `422`
`account_not_pending_deletion`, `503` `cpanel_unavailable`.

---

### cPanel Accounts / Session

`POST /api/cpanel_accounts/:cpanel_account_username/session` — mint a one-time login
URL for the account's cPanel interface. **OAuth-blocked**; needs `can_edit`. Returns
**`200`**.

```json
{ "url": "https://cpanel.example.net/..." }
```

**The full URL is generated by the hosting server, not by CloudPress** — its port,
path and query are whatever that server returns, and this API does not impose or
guarantee any particular shape for them. Treat the value as **opaque**: follow it
as-is and never parse, rebuild or pattern-match it.

The URL is single-use and short-lived — **treat it as a credential; do not log or
cache it.** Like `POST /api/sites/:id/sso` this returns the URL and never redirects.

Only the **host** of the returned URL is validated, against the server CloudPress just
contacted (exact, case-insensitive — no suffix or wildcard matching). A URL on any
other host is rejected with **`422`** `sso_url_rejected` and never returned. The port
and path are not validated, which is another reason not to depend on them.

**Codes:** `400` `missing_account`, `401` `user_required`, `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized`, `404` `account_not_found`, `422`
`sso_url_rejected`, `503` `cpanel_unavailable` (server unreachable or authentication
to it failed — retryable).

Unlike the password and domain endpoints this is **deliberately allowed while the
account is pending deletion**: opening a control panel on one is how a customer
retrieves their files before the retention window closes.

---

### cPanel Accounts / Domains

**Base route:** `/api/cpanel_accounts/:cpanel_account_username/domains` — aliases
(parked), subdomains and add-on domains. The list is `cpanel:read`; create, update and
delete are **OAuth-blocked** and need `billing`. Hosting accounts only — a mail-only
account answers `404` `account_not_found` here.

#### GET .../domains — list the account's domains

Read live from the hosting server (falling back to its cached copy), so a domain added
through this API is visible as soon as the server has finished building it.

```json
{
  "domains": [
    { "name": "example.com", "type": "main", "domain_type": null,
      "document_root": "/home/acme123/public_html" },
    { "name": "shop.example.com", "type": "sub", "domain_type": "subdomain",
      "document_root": "/home/acme123/public_html/shop" }
  ],
  "usage": {
    "addon":     { "count": 1, "limit": 3,    "unlimited": false, "at_limit": false },
    "alias":     { "count": 0, "limit": null, "unlimited": true,  "at_limit": false },
    "subdomain": { "count": 1, "limit": null, "unlimited": false, "at_limit": false }
  }
}
```

| Field | Type | Notes |
|-------|------|-------|
| `domains[].name` | String | |
| `domains[].type` | String / null | The **raw** type cPanel reports (`main`, `addon`, `sub`, `parked`, `alias`, …) — server-dependent. |
| `domains[].domain_type` | String / null | The normalized vocabulary this API speaks: `parked`, `subdomain`, `addon`, or `null`. Derived server-side by mapping the raw `type`. It is `null` **both** for the main domain (which cannot be removed) **and for any raw `type` the mapping does not recognize** — the vocabulary is server-dependent, so an unfamiliar value normalizes to `null` rather than erroring. A `null` here therefore means "not removable through this API", not "this is the main domain"; use `type` to tell the two apart. |
| `domains[].document_root` | String / null | The absolute path of the domain's document root on the hosting server. `null` when it could not be read (the key is always present). An alias reports the main domain's root unless the server lists its own. |
| `usage.<kind>.count` | Integer | Per-kind counter for `addon` / `alias` / `subdomain`. |
| `usage.<kind>.limit` | Integer / null | `null` when unlimited **or unknown** — the two are not distinguished by this field. |
| `usage.<kind>.unlimited` | Boolean | `true` only when the server actually said "unlimited". |
| `usage.<kind>.at_limit` | Boolean | `true` only against a real numeric cap, so an unknown limit never reads as blocked. |

**Codes:** `400` `missing_account`, `403` `cpanel_not_enabled`, `404`
`account_not_found`, `503` `cpanel_unavailable`.

#### POST .../domains — add a domain. Returns **`202`**.

```json
{ "domain_type": "addon", "domain": "second-example.com", "dir": "public_html/second" }
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain_type` | String | Yes | `parked`, `subdomain`, or `addon`. |
| `domain` | String | For `parked` and `addon` | The full hostname. It must already be registered **and** owned by this workspace. |
| `label` | String | For `subdomain` | A single DNS label, no dots. |
| `rootdomain` | String | For `subdomain` | The parent, which must be one of this account's own domains. |
| `dir` | String | No | Document root (subdomain/addon). |
| `connect_method` | String | No | `zone`, `nameservers` or `a_record`. `a_record` means CloudPress writes no DNS records for the domain (you point it yourself). `nameservers` is accepted only for a registrable domain itself, not a name under it. Any other value is `invalid_connect_method`. Ignored for `subdomain`. |
| `seed_dns` | Boolean | No | `false` is treated as `connect_method: "a_record"` when `connect_method` is omitted. |
| `mail` | Boolean | No | Also set up the domain's mail DNS records. Defaults to `false`; has no effect if the domain's mail is already served by Mailspace. Ignored for `subdomain`. |
| `replace_records` | Boolean | No | Consent to replace DNS records that are in the way (see `conflicts_found` below). Defaults to `false`. |
| `approved_conflicts` | Array of String | No | With `replace_records`, the `record_guid` values from a previous `conflicts` list that you approve replacing. Omit to approve every conflict found at that moment. If a conflicting record outside your list turns up, the call is refused with `conflicts_found` again. |

An alias's share target is **not** a parameter — it is always resolved server-side to
the account's primary domain.

```json
{ "status": "accepted", "domain": "second-example.com", "domain_type": "addon" }
```

**`202`, not `201`, and it matters:** the server returns success from the create
before the vhost/zone rebuild finishes, so the domain can be missing from
`GET .../domains` for a short while afterwards. Poll that list for the domain rather
than treating this response as proof it is live. DNS records, unless you chose
`a_record`, are set up in the background after the `202`; the response does not report
their progress.

**`conflicts_found`.** When creating an alias or add-on would write DNS records that
collide with records already in the zone, and `replace_records` is not set, the call is
refused with **`422`** and a `conflicts` array alongside `errors` and `code`:

```json
{ "errors": ["..."], "code": "conflicts_found",
  "conflicts": [ { "record_guid": "<guid>", "type": "A", "host": "example.com",
                   "value": "192.0.2.10", "site_name": null, "managed_by": null } ] }
```

`site_name` names the site using the record (or `null`); `managed_by` is `null` for a
record you created. Retry with `replace_records: true` (optionally with
`approved_conflicts`) to replace them. Whether a given create is checked depends on the
connect method and the hosting server, so do not rely on it never or always occurring.

**Codes:** `400` `missing_account`; `401` `user_required`; `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized` / `pending_deletion`; `404` `account_not_found`;
`422` `invalid_domain_type` / `domain_blank` / `invalid_hostname` / `label_blank` /
`invalid_label` / `rootdomain_blank` / `invalid_parent_domain` / `domain_not_eligible` /
`hostname_redirected` / `addon_domain_limit_reached` / `alias_domain_limit_reached` / `domain_create_failed` /
`domain_already_on_account` / `domain_on_other_own_account` / `invalid_connect_method` /
`conflicts_found` / `main_domain_temporary`; `503` `cpanel_unavailable`.

`main_domain_temporary` means the account still has the temporary main domain it was
created with (an order placed without `domain`). No domain of any type can be added
until its main domain is set in the dashboard; there is no API for that step.

`domain_not_eligible` is deliberately generic — distinguishing the reasons would let a
client probe how any domain is known on the platform. `domain_already_on_account` means
the domain is already on this account; `domain_on_other_own_account` means it is on
another of this workspace's cPanel accounts — the body carries **`holder_username`**
naming it; remove it there first. `hostname_redirected` means a redirect (any workspace's) uses the domain or its `www` name; delete the redirect first.

#### PATCH .../domains/:id (or PUT) — change a document root. Returns **`200`**.

`:id` is the domain **name**. Moves where an add-on domain or subdomain is served from.
**OAuth-blocked**; needs `billing`. Synchronous.

```json
{ "document_root": "public_html/shop" }
```

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `document_root` | String | Yes | A folder that **already exists** inside the account's home directory, **relative to it**. Refused: the home directory itself, an absolute path, a path with a hidden (dot-prefixed) segment or `~` or `\`, a path over 255 characters, or a system folder (for example `etc`, `mail`, `ssl`, `tmp`, `logs`, `backups`). |

Only an **add-on domain or subdomain** has an editable root; the main domain and aliases
answer `document_root_not_editable`.

```json
{ "status": "updated", "domain": "shop.example.com",
  "document_root": "/home/acme123/public_html/shop",
  "previous_document_root": "/home/acme123/public_html/shop-old",
  "also_affected": [] }
```

`status` is `updated`, or `unchanged` when the domain already served from that folder.
Both roots in the response are **absolute** paths, while the request is relative.
`also_affected` lists other domains on the account that share the same site directory
setting and therefore move too (possibly empty).

**Codes:** `400` `missing_account`; `401` `user_required`; `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized` / `pending_deletion`; `404` `account_not_found` /
`domain_not_found`; `422` `document_root_not_editable` / `invalid_document_root` /
`document_root_not_found` / `document_root_update_failed`; `503` `cpanel_unavailable`.

#### DELETE .../domains/:id — remove a domain. Returns **`200`**.

`:id` is the domain **name** (dots and all). The domain must be one of *this*
account's own domains; anything else answers `404` `domain_not_found`, the same
generic answer an unknown name gets, so this cannot be used to probe what lives
elsewhere on the platform.

The kind of removal is derived server-side from the domain's own listed row — there is
**no `domain_type` parameter** and a supplied one is ignored. The main domain cannot
be removed (`invalid_domain_type`); cancel the account instead.

Optional param `rootdomain` is a hint for a subdomain's parent, honored only when it
is genuinely one of this account's own parents; otherwise the server-side derivation
wins.

Removal of any kind queues, in the background, the removal of the DNS records CloudPress
itself created for the domain; the DNS zone and records you created are left in place.

```json
{ "status": "removed", "domain": "second-example.com", "domain_type": "addon" }
```

**Codes:** `400` `missing_account`; `401` `user_required`; `403` `cpanel_not_enabled` /
`trial_account` / `not_authorized` / `pending_deletion`; `404` `account_not_found` /
`domain_not_found`; `422` `invalid_domain_type` / `temporary_domain_not_removable` /
`domain_remove_failed`; `503` `cpanel_unavailable`. `temporary_domain_not_removable`:
the named domain is a temporary domain, which cannot be removed whatever type the
domain list reports for it.
