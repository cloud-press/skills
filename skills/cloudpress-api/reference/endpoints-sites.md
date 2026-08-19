# Sites & Site Resources

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites

**Base route:** `/api/sites` — scopes `sites:read` / `sites:write`.

A soft-deleted ("pending delete") site behaves differently on nearly every endpoint in
this file — read [Pending-delete lock](#pending-delete-lock) before using any of them.

#### GET /api/sites
Lists the sites for the authenticated account.

**Not paginated.** Unlike the other index endpoints there is no `page`/`per_page`
parameter and no pagination metadata — the full set comes back in one response.

**Not "active only" either.** The set is *active **plus** pending-delete* sites, so a
soft-deleted site awaiting purge is still listed. Filter on `pending_delete` if you
want only live sites.

Each item:
```json
{ "id": "<guid>", "name": "my-site", "created_at": "...", "updated_at": "...",
  "primary_domain": "my-site.example.com", "location": "pdx", "package": "Basic",
  "dunning_suspended": false, "pending_delete": false, "delete_scheduled_at": null,
  "account": { "id": "<guid>", "name": "Acme" } }
```

| Field | Notes |
|---|---|
| `pending_delete` | Always present. `true` while the site is soft-deleted and awaiting purge. |
| `delete_scheduled_at` | Always present. The frozen purge date; `null` for a live site. |
| `dunning_suspended` | The subscription status stays `active` for a dunning-suspended site, so this is the only signal in the list that per-site endpoints will return `402`. |

#### GET /api/sites/:id

This endpoint returns **one of two completely different bodies**. Read `pending_delete`
first and branch on it — a client that assumes the live shape will find most of its
fields missing (not null: *absent*) for a pending-delete site.

**Live site** (`pending_delete: false`):
```json
{
  "site": {
    "id": "<guid>", "name": "my-site", "primary_domain": "my-site.example.com",
    "location": "pdx", "package": "Basic", "pending_delete": false,
    "region": "pdx01", "php_version": "8.2",
    "domain_cname": "<cdn-hostname>",
    "sftp_base_path": "/home/sftpuser/apps/<service>/wordpress",
    "dunning_suspended": false,
    "account": { "id": "<guid>", "name": "Acme" },
    "domains": [ ... ],
    "subscription": { "id": "<guid>", "status": "active", "created_at": "...", "updated_at": "...",
      "price": { "amount_cents": 1000, "term": "monthly" }, "product": { "id": "basic", "name": "Basic" } },
    "ssh": { "ipaddr": "192.0.2.10", "username": "user", "password": "...", "port": 22 },
    "created_at": "...", "updated_at": "..."
  }
}
```

| Field | Notes |
|---|---|
| `php_version` | Key always present; the value is `null` when the running container's variant cannot be read. |
| `sftp_base_path` | `/home/sftpuser/apps/<service>/wordpress`, where `<service>` is the site's container-service name — or `null` when the service cannot be resolved. **Read it from the response; do not construct it.** |
| `ssh` | Key always present. When the site has no SFTP credentials the value is an **empty object `{}`** — not `null`, not absent. |
| `domain_cname` | The site's CDN hostname, assigned per site by the CDN. Use the returned value; there is no pattern to derive it from. |

**Pending-delete site** (`pending_delete: true`) — a reduced payload with a different key set:
```json
{
  "site": {
    "id": "<guid>", "name": "my-site", "primary_domain": "my-site.example.com",
    "created_at": "...", "updated_at": "...",
    "location": "pdx", "package": "Basic",
    "pending_delete": true, "status": "pending_delete",
    "delete_scheduled_at": "2026-09-01T00:00:00Z",
    "account": { "id": "<guid>", "name": "Acme" }
  }
}
```

`region`, `php_version`, `domain_cname`, `sftp_base_path`, `dunning_suspended`,
`domains`, `subscription` and `ssh` are **omitted entirely** in this branch — the site
is powered off, so those would either reach into a dead container or describe state
that no longer applies. `status` and `delete_scheduled_at` appear only here.

#### PATCH /api/sites/:id
Update name and/or change plan.
```json
{ "name": "new-site-name", "plan": "professional" }
```
- **Name-only** rename returns **`202`** (no body); a name validation failure returns **`422`** `{"errors":[...]}`.
- **Plan change** flows through the cart/billing system and returns the **same cart envelope** as orders (poll the cart) — it does **not** return a `task_id`. The envelope's `poll_url` is an **absolute URL**, not a path: request it as given rather than joining it onto the API base. Constraints/errors: `multi_site_resize_unsupported` (422, single-site accounts only), `subscription_not_proratable` (422), `no_price_for_plan` (422), `cart_pay_failed` (422), unknown/unavailable product — `unknown_product`/`product_unavailable` (400), `no_default_payment_method` (400), billing-settling guard (**422** `billing_settling`).
- Blocked by the pending-delete lock (**403** `pending_delete`).

#### POST /api/sites — no-op stub, returns `400`.

#### DELETE /api/sites/:id — soft-delete the site (async via job). Returns **`200`** with an empty body.

**Permission gate (stricter than every other write here).** The caller must hold the
**billing-management role** on the site's account — not merely site-edit permission.
Failing that, the request is refused with **`403`** `{"errors":["Not Authorized"]}`
before anything else runs.

Unlike the sibling permission checks, this one grants **no platform-staff bypass**: a
staff user who is not an actual member of the account holding that role is refused
exactly like any other caller.

Also blocked by the billing-settling guard (**422** `billing_settling`) and, for a site
already soft-deleted, by the pending-delete lock (**403** `pending_delete`).

---

### Pending-delete lock

A site can be **soft-deleted**: it stops running and is retained until a scheduled
purge. While it is in that state, **every nested resource under
`/api/sites/:site_id/...` documented in this file is locked — reads included, not just
writes**. That covers backups, backup exports, restores, restart, domains,
certificates, SSO and variants. Each returns:

**`403 Forbidden`**
```json
{ "errors": ["This site is pending deletion and is locked. Restore it to make changes."],
  "code": "pending_delete",
  "delete_scheduled_at": "2026-09-01T00:00:00Z" }
```

On the site resource itself the behaviour differs: `GET /api/sites` still lists the
site and `GET /api/sites/:id` still answers (with the reduced pending-delete payload
above), while `PATCH` and `DELETE /api/sites/:id` are locked like everything else.

A `403 pending_delete` is not an authorization problem and retrying will not clear it —
the site must be restored first. Check `pending_delete` on the site before calling any
nested endpoint.

---

### Sites / Backups

**Base route:** `/api/sites/:site_id/backups` — scopes `sites:read` / `sites:write`. (No feature flag.)

#### GET .../backups
Backups grouped by volume, as a JSON **object keyed by volume label**.
```json
{
  "wordpress": { "id": 1, "size": 10.5, "usage": 3.2, "archives": [ { "id": "abc123", "name": "Daily Backup", "created": "2024-01-15T10:00:00Z" } ] },
  "mysql": { "id": 2, "size": 5.0, "usage": 1.1, "archives": [ ... ] }
}
```
`size` = volume capacity (GB); `usage` = compressed/deduplicated backup size (GB).

Three distinct "nothing here" shapes — do not conflate them:

- **No volumes at all** → the response is `[]`, an empty **array**, not an empty object.
- **A volume with no backup configured** → that volume is **omitted entirely**; its label is not a key in the object. Absence of a key is not the same as an empty one.
- **A volume with a backup but no archives** → the key is present with an empty object `{}` (no `id`/`size`/`usage`/`archives`).

#### PATCH .../backups/:id — create backup
`:id` is the integer volume ID. Returns **`202`**. Unknown volume → `404` `{"errors":["Volume not found"]}`.
```json
{ "name": "Pre-migration snapshot" }
```

#### DELETE .../backups/:id — delete backup. Returns **`202`**. Unknown volume → `404` `{"errors":["Volume not found"]}`.
```json
{ "backup_id": "abc123" }
```

---

### Sites / Backup Exports

**Base route:** `/api/sites/:site_id/backups/:id/export` — download a backup archive as
a `.tar.gz`. The member segment is the **integer volume ID** (the route's member
parameter is `:id`, inherited from the backups resource — there is no `volume_id`
parameter), and `backup_id` is the archive ID; both come from the
[backups list](#sites--backups).

**Scope `sites:write` on BOTH the request and the status read**, and both also require
**edit** permission on the site. That is not a mistake: the status response hands back
a presigned URL that grants read of the entire site backup, so it is gated as a write
rather than a read — a `sites:read` token cannot retrieve it.

#### POST .../export — request an export. Returns **`202`**.

```json
{ "backup_id": "abc123" }
```

```json
{ "status": "preparing", "backup_id": "abc123" }
```

A `202` does **not** guarantee a *new* export started — if one is already in flight for
that volume the duplicate is dropped. The status endpoint reflects the real archive
state and is the only thing worth polling; there is no task id to follow.

#### GET .../export?backup_id=abc123 — export status

```json
{ "status": "ready", "url": "https://...", "expires_at": "2026-08-18T12:00:00Z", "size": 524288000 }
```

| Field | Type | Notes |
|-------|------|-------|
| `status` | String | `none`, `in_progress`, `ready`, `expired`, or `failed`. |
| `url` | String | **Only when `ready`.** Short-lived presigned HTTPS download URL. |
| `expires_at` | String (ISO 8601) | Only when `ready` — when that URL lapses. |
| `size` | Integer | Only when `ready` — export size in bytes. |
| `error` | String | Only when `failed` — human-readable reason. |

**`url` is a bearer secret** granting read of the whole backup. It appears only while
`ready`, only in this response body, and the response is sent `Cache-Control: no-store`.
Do not log it, cache it, or pass it on.

**Errors:** `422` `{"errors":["backup_id is required"]}` when `backup_id` is absent (on
either verb); `404` `{"errors":["Volume not found"]}` for an unknown volume;
`404` `{"errors":["Backup not found"]}` for an unknown archive on the status read.

```bash
curl -H "Authorization: Bearer $CLOUDPRESS_TOKEN" -H "X-Auth-Account: $ACCOUNT_ID" \
  "https://my.cloudpress.com/api/sites/$SITE_ID/backups/1/export?backup_id=abc123"
```

---

### Sites / Restores

**Base route:** `/api/sites/:site_id/restores` — scope `sites:write`.

#### PATCH .../restores/:id — restore a backup
`:id` is the volume ID; `backup_id` is the archive ID. Returns **`202`**.
Unknown volume → `404` `{"errors":["Volume not found"]}`.
```json
{ "backup_id": "abc123" }
```

---

### Sites / Restart

`POST /api/sites/:site_id/restart` — restart the WordPress container. No params. Returns **`202`**. Scope `sites:write`.

```bash
curl -X POST -H "Authorization: Bearer $CLOUDPRESS_TOKEN" -H "X-Auth-Account: $ACCOUNT_ID" \
  https://my.cloudpress.com/api/sites/$SITE_ID/restart
```

---

### Sites / Domains

**Base route:** `/api/sites/:site_id/domains` — scopes `sites:read` / `sites:write`. (No feature flag.)

#### GET .../domains — list site domains
#### POST .../domains — connect a domain. Returns **`202`**.

The domain becomes the site's **primary** when the site has none yet, otherwise it is
added as an **alias**. There is no parameter to choose — promote an existing alias with
`PATCH .../domains/:id` instead.

```json
{ "domain": "example.com", "provision_method": "cname" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain` | String | Yes | FQDN. Blank → **`400`** `{"errors":["Domain can't be blank."],"code":"domain_blank"}`. |
| `provision_method` | String | No | `cname` (default) or `dns` — any value other than the exact string `dns` is treated as `cname`. |
| `replace_records` | Boolean | No | See below — narrower than it looks. |

**`replace_records` only has an effect when the zone-conflict check actually runs**, and
that check runs in exactly one case: a `dns` connect that resolves onto a DNS zone
already hosted for this billing family. It is ignored for a `cname` connect, and
ignored for a `dns` connect where no family-hosted zone resolves (the manual
NS-delegation path). When the check does run and finds colliding records, the request
is rejected with `conflicts_found`; resend with `replace_records: true` to destroy
them and proceed.

**Success responses**

- CNAME: `{ "id": "<guid>", "cname": "<cname-target>" }` — the target is derived from the site's location/region. Point the record at the value this response returns.
- DNS (delegates the zone): `{ "id": "<guid>", "ns1": "<nameserver-1>", "ns2": "<nameserver-2>" }`

> **Nameservers are account-derived and are returned in this response — never hardcode
> them.** The pair resolves from the account's own nameservers, else the **highest** ancestor
> account's in the account chain, else a platform-wide default. They therefore differ
> between accounts and between resellers, and can change. Delegate the zone to exactly
> the two values `ns1`/`ns2` carry in the response you received. Delegating to a
> guessed or remembered hostname takes the domain dark.

**Error codes:**

| Code | Status | Meaning |
|---|---|---|
| `domain_blank` | `400` | No `domain` supplied. |
| `conflicts_found` | `422` | A `dns` connect hit existing records in the zone. The body carries a `conflicts` array describing them — retry with `replace_records: true` to replace them, or resolve them yourself first. |
| `hostname_in_use` | `422` | The hostname is already attached to a different site **anywhere in the billing family** — not just in the workspace you are calling with. The blocking site may therefore be one this token cannot see, including a pending-delete site still holding the hostname. |
| `invalid_domain` | `422` | Validation or ownership rejection. Also the answer for a `dns` request against a root that a **different** customer holds a registration for, which is refused so a zone name cannot be claimed out from under them. |

#### PATCH .../domains/:id — promote to primary. No params. **`202`**.
#### DELETE .../domains/:id — remove domain. **`202`**.

#### External-DNS Certificates (DNS-01)
Pre-provision a Bunny SSL cert for a hostname whose DNS is elsewhere. **Requires CDN active** (else `409 cdn_not_active`).

**Wildcard certificates are not supported by this flow and there is no `wildcard`
parameter or field anywhere in it.** Bunny validates the wildcard CNAME when the
hostname is registered, which cannot happen before DNS cutover — that would defeat the
entire point of pre-issuance. Request the exact hostname.

- `GET /api/sites/:site_id/domains/:id/certificate` — status (scope `sites:read`). The body has exactly these five keys:
  ```json
  { "provision_type": "dns01_external", "challenge": { ... },
    "requested_at": "...", "issued_at": null, "active": false }
  ```
  `provision_type` is one of `null` | `"http01"` | `"dns01_external"` | `"custom"`.
  `challenge` is the DNS-01 TXT record to add while issuance is pending, shape
  `{ "TxtRecordName": "_acme-challenge.host", "TxtRecordValue": "<token>", "ExpiresAt": "<iso8601>" }`,
  and is `null` otherwise. `requested_at` and `issued_at` are timestamps or `null`.
- `POST /api/sites/:site_id/domains/:id/request_certificate` — step 1. **Takes no parameters — the action reads no request body at all.** Returns the DNS-01 TXT challenge to add. (scope `sites:write` **and** site write/modify permission)
- `POST /api/sites/:site_id/domains/:id/complete_certificate` — step 2 (after the TXT record is live); Bunny validates and issues. (scope `sites:write` **and** site write/modify permission)
- `POST /api/sites/:site_id/domains/:id/refresh_certificate` — step 3, the recovery step. Re-reads the certificate status upstream: if a certificate is already active (for example one issued out-of-band through the standard flow) the domain is resolved; if issuance is still pending, completion is re-attempted. It never re-requests a new TXT challenge, so it is safe to call repeatedly while waiting. (scope `sites:write` **and** site write/modify permission)

All three write steps pass through the Bunny responder, so upstream failures surface as **`502`** and an unprovisioned CDN as **`409`** `cdn_not_active`.

---

### Sites / SSO

**Base route:** `/api/sites/:site_id/sso` — **OAuth-blocked** (session/API-key only).

#### GET .../sso — list WordPress users
```json
{ "users": [ { "ID": 1, "user_login": "admin", "display_name": "Admin",
  "user_email": "admin@example.com", "user_registered": "...", "roles": "administrator",
  "url": "https://example.com/wp-admin/?autologin=1&..." } ] }
```

#### POST .../sso — generate SSO URL
```json
{ "kind": "wordpress", "username": "admin" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `kind` | String | No | `wordpress` (default if omitted/unknown) or `database` |
| `username` | String | Yes for non-`database` | WP username; ignored for `database` |

Success → `200` `{ "url": "..." }`.

Two different failure statuses — they are not interchangeable:

- **`422`** `{"errors":["Missing username"]}` — request validation, raised before anything is attempted, when `kind` is anything other than `database` and `username` is blank or absent. Fix the request and retry.
- **`400`** `{"errors":[...]}` — the SSO generation itself failed downstream. The message comes from the underlying service; retrying the same request usually will not help.

**Authorization:** without `wp_login`, you can only generate URLs for WP users the token's user is linked to; with `wp_login`, any user in the index.

#### Top-level `POST /api/sso`
Reserved stub — always returns **`401`** (account-level SSO not implemented). Requires `X-Auth-Account`.

---

### Sites / Variants (PHP version)

**Base route:** `/api/sites/:site_id/variants` — scopes `sites:read` / `sites:write`.

- `GET .../variants` — `{ "php": [ { "id": 2, "label": "PHP 8.2", "is_default": true, "active": true } ] }`

  The `php` key is always present, but its value has three states: an array of variants, an **empty array** `[]` when the site's image exposes no variants, or **`null`** when the variant list could not be retrieved at all. Handle `null` — it is not the same as "no versions available".
- `PATCH .../variants/php` — change PHP version; body `{ "variant_id": 3 }`; returns **`202`** `{ "task_id": 456 }`. Non-`php` variant → `422`.
