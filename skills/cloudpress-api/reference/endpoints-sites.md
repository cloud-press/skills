# Sites & Site Resources

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites

**Base route:** `/api/sites` — scopes `sites:read` / `sites:write`.

#### GET /api/sites
List active sites (paginated). Each item:
```json
{ "id": "<guid>", "name": "my-site", "created_at": "...", "updated_at": "...",
  "primary_domain": "my-site.cloudpress.io", "location": "us-east", "package": "starter",
  "dunning_suspended": false, "account": { "id": "<guid>", "name": "Acme" } }
```

#### GET /api/sites/:id
```json
{
  "site": {
    "id": "<guid>", "name": "my-site", "primary_domain": "my-site.cloudpress.io",
    "location": "us-east", "region": "US East", "package": "starter", "php_version": "8.2",
    "domain_cname": "cname.cloudpress.io", "sftp_base_path": "/var/www",
    "account": { "id": "<guid>", "name": "Acme" },
    "domains": [ ... ],
    "subscription": { "id": "<guid>", "status": "active", "created_at": "...", "updated_at": "...",
      "price": { "amount_cents": 1000, "term": "monthly" }, "product": { "id": "starter", "name": "Starter" } },
    "ssh": { "ipaddr": "192.0.2.10", "username": "user", "password": "...", "port": 22 },
    "created_at": "...", "updated_at": "..."
  }
}
```

#### PATCH /api/sites/:id
Update name and/or change plan.
```json
{ "name": "new-site-name", "plan": "professional" }
```
- **Name-only** rename returns **`202`** (no body); a name validation failure returns **`422`** `{"errors":[...]}`.
- **Plan change** flows through the cart/billing system and returns the **same cart envelope** as orders (poll the cart) — it does **not** return a `task_id`. Constraints/errors: `multi_site_resize_unsupported` (422, single-site accounts only), `subscription_not_proratable` (422), `no_price_for_plan` (422), `cart_pay_failed` (422), unknown/unavailable product — `unknown_product`/`product_unavailable` (400), `no_default_payment_method` (400), billing-settling guard (**422** `billing_settling`).

#### POST /api/sites — no-op stub, returns `400`.
#### DELETE /api/sites/:id — delete the site (async via job). Returns **`200`**; blocked by the billing-settling guard (**422** `billing_settling`).

---

### Sites / Backups

**Base route:** `/api/sites/:site_id/backups` — scopes `sites:read` / `sites:write`. (No feature flag.)

#### GET .../backups
Backups grouped by volume. Returns `[]` if no volumes; a volume with no archives renders `{}`.
```json
{
  "wordpress": { "id": 1, "size": 10.5, "usage": 3.2, "archives": [ { "id": "abc123", "name": "Daily Backup", "created": "2024-01-15T10:00:00Z" } ] },
  "mysql": { "id": 2, "size": 5.0, "usage": 1.1, "archives": [ ... ] }
}
```
`size` = volume capacity (GB); `usage` = compressed/deduplicated backup size (GB).

#### PATCH .../backups/:id — create backup
`:id` is the integer volume ID. Returns **`202`**. Unknown volume → `404` `{"errors":["Volume not found"]}`.
```json
{ "name": "Pre-migration snapshot" }
```

#### DELETE .../backups/:id — delete backup. Returns **`202`**.
```json
{ "backup_id": "abc123" }
```

---

### Sites / Restores

**Base route:** `/api/sites/:site_id/restores` — scope `sites:write`.

#### PATCH .../restores/:id — restore a backup
`:id` is the volume ID; `backup_id` is the archive ID. Returns **`202`**.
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
#### POST .../domains — add a domain. Returns **`202`**.
```json
{ "domain": "example.com", "provision_method": "cname" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `domain` | String | Yes | FQDN. Blank → `400` `{"errors":["Domain can't be blank."]}`; invalid/unsavable → `422` `{"errors":[...]}`. |
| `provision_method` | String | No | `cname` (default) or `dns` — any value other than the exact string `dns` is treated as `cname` |

- CNAME: `{ "id": "<guid>", "cname": "sites.cloudpress.io" }`
- DNS (delegates zone): `{ "id": "<guid>", "ns1": "ns1.cloudpress.com", "ns2": "ns2.cloudpress.com" }`

#### PATCH .../domains/:id — promote to primary. No params. **`202`**.
#### DELETE .../domains/:id — remove domain. **`202`**.

#### External-DNS Certificates (DNS-01)
Pre-provision a Bunny SSL cert for a hostname whose DNS is elsewhere. **Requires CDN active** (else `409 cdn_not_active`).

- `GET /api/sites/:site_id/domains/:id/certificate` — status (scope `sites:read`). `provision_type` is one of `null` | `"http01"` | `"dns01_external"` | `"custom"`.
  ```json
  { "provision_type": "dns01_external", "wildcard": false, "challenge": { ... },
    "requested_at": "...", "issued_at": null, "active": false }
  ```
- `POST /api/sites/:site_id/domains/:id/request_certificate` — step 1; body `{ "wildcard": true|false }`; returns the DNS-01 TXT challenge to add. (scope `sites:write` **and** site write/modify permission)
- `POST /api/sites/:site_id/domains/:id/complete_certificate` — step 2 (after TXT is live); Bunny validates and issues. (scope `sites:write` **and** site write/modify permission)

Both write steps pass through the Bunny responder, so upstream failures surface as **`502`** and an unprovisioned CDN as **`409`** `cdn_not_active`.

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

Success → `200` `{ "url": "..." }`; failure → `400` `{"errors":[...]}`. **Authorization:** without `wp_login`, you can only generate URLs for WP users the token's user is linked to; with `wp_login`, any user in the index.

#### Top-level `POST /api/sso`
Reserved stub — always returns **`401`** (account-level SSO not implemented). Requires `X-Auth-Account`.

---

### Sites / Variants (PHP version)

**Base route:** `/api/sites/:site_id/variants` — scopes `sites:read` / `sites:write`.

- `GET .../variants` — `{ "php": [ { "id": 2, "label": "PHP 8.2", "is_default": true, "active": true } ] }`
- `PATCH .../variants/php` — change PHP version; body `{ "variant_id": 3 }`; returns **`202`** `{ "task_id": 456 }`. Non-`php` variant → `422`.
