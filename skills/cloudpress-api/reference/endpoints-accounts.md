# Accounts, Users & API Keys

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### GET /api/about

Returns API version, current user, available locations, products, and PHP versions. Accepts **any** valid token (no scope required).

```bash
curl -H "Authorization: Bearer $CLOUDPRESS_TOKEN" https://my.cloudpress.com/api/about
```

```json
{
  "version": "1.0",
  "logged_in_as": "<user_guid>",
  "account_scoped": "<account_guid or null>",
  "locations": [ { "id": "us-east", "name": "US East" } ],
  "products": [ { "id": "starter", "name": "Starter", "description": "..." } ],
  "php": [ { "id": 1, "label": "PHP 8.2", "is_default": true } ]
}
```

`php` is `[]` when no versions are available.

---

### Accounts

**Base route:** `/api/accounts` — **OAuth-blocked** (session/API-key only).

#### GET /api/accounts
List accounts the token's user can access.

#### GET /api/accounts/:id
View an account.

```json
{
  "account": {
    "id": "<guid>", "name": "Acme Corp",
    "reseller": false, "is_trial": false, "trial_start": null, "trial_end": null,
    "parent_account": { "id": "<guid>", "name": "Parent" },
    "reseller_billing_plan": null,
    "account_roles": [ {
        "inherited_from": null,
        "role": { "id": 1, "name": "admin", "label": "Administrator",
          "is_admin": true, "can_edit": true, "can_create": true,
          "can_destroy": true, "billing": true, "wp_login": true },
        "user": { "id": "<guid>", "fname": "Jane", "lname": "Doe", "email": "jane@example.com" },
        "created_at": "...", "updated_at": "..." } ],
    "nameservers": [], "created_at": "...", "updated_at": "..."
  }
}
```

#### POST /api/accounts
Create an account. Two modes:
- **Top-level** — no `X-Auth-Account`; requires admin user.
- **Sub-account** — `X-Auth-Account` = parent GUID; requires admin role on parent AND parent must be a reseller.

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `account.name` | String | Yes | The only param accepted from non-admin callers. |

(Admin callers may additionally set `is_trial`, `trial_start`, `trial_end`, `reseller`, `reseller_bill_trial`, `billing_plan_id`, `parent_account_guid`. `term` is **not** an accepted create/update param.)

#### PATCH /api/accounts/:id
Update account name. Requires edit permission. Returns **`202`**.

#### DELETE /api/accounts/:id
Delete account. Requires destroy permission. Returns **`202`**.

---

### Account Roles

**Base route:** `/api/accounts/:account_id/roles` — requires admin on the account. **OAuth-blocked.**

- `GET /api/accounts/:account_id/roles` — list roles
- `GET /api/accounts/:account_id/roles/:user_id` — view a user's role
- `POST /api/accounts/:account_id/roles` — invite an existing user by email. Returns **`202`**.
  ```json
  { "email": "user@example.com", "user_role_id": 2 }
  ```
- `PATCH /api/accounts/:account_id/roles/:user_id` — change role
  ```json
  { "account_role": { "user_role_id": 3 } }
  ```
- `DELETE /api/accounts/:account_id/roles/:user_id` — remove user. **`202`**. Inherited role → **`422`** `"Unable to remove an inherited role."`

Use `GET /api/user_roles` for valid `user_role_id` values.

---

### API Keys

**Base route:** `/api/api_keys` — for the authenticated user. **OAuth-blocked.**

- `GET /api/api_keys` — list (no token value)
- `GET /api/api_keys/:id` — view (no token value)
- `POST /api/api_keys` — create; **token returned only on creation**
  ```json
  { "api_key": { "name": "My Integration" } }
  ```
- `PATCH /api/api_keys/:id` — rename
- `DELETE /api/api_keys/:id` — delete. Returns **`202`**.

Keys created here are always non-admin and non-system (`is_admin` / `system_managed` are forced `false`).

---

### Subscriptions

**Base route:** `/api/subscriptions` — **requires `X-Auth-Account`**; scope `billing:read`.
```json
{
  "subscription": { "id": "<guid>", "status": "active", "created_at": "...", "updated_at": "...",
    "price": { "amount_cents": 1000, "term": "monthly" }, "run_rate": 1000,
    "sites": [ { "id": "<guid>", "name": "my-site", "created_at": "...", "updated_at": "...",
      "primary_domain": "my-site.cloudpress.io", "location": "us-east", "package": "starter", "dunning_suspended": false } ],
    "product": { "id": "starter", "name": "Starter" } }
}
```

---

### Users

**Base route:** `/api/users` — **requires `X-Auth-Account`** + admin on the account; the account must be a **reseller** (`422 "Must have reseller permissions"` on create/update/delete otherwise). **OAuth-blocked.**

- `GET /api/users` — list; `GET /api/users/:id` — view (fields include `account_brand_id`, `locale`).
- `POST /api/users` — create a sub-user. Creating with a CloudPress admin account → `422`.
  ```json
  { "user": { "fname": "Jane", "lname": "Doe", "email": "jane@example.com",
    "company_name": "Acme", "locale": "en", "billing_term": "monthly" } }
  ```
  | Param | Type | Required | Notes |
  |-------|------|----------|-------|
  | `user.fname` / `user.lname` / `user.email` | String | Yes | |
  | `user.company_name` | String | No | |
  | `user.locale` | String | No | `en` or `nl` |
  | `user.billing_term` | String | No | `monthly` or `annual` |

  Response:
  ```json
  { "user": { "id": "<guid>", "fname": "Jane", "lname": "Doe", "email": "jane@example.com",
    "created_at": "...", "updated_at": "...", "password": "auto-generated", "account_id": "<guid>", "api_token": "<token>" } }
  ```
  `password` and `api_token` are returned **only on creation** — store them immediately.
- `PATCH` / `DELETE` — not permitted (return `401`).

---

### User Roles

`GET /api/user_roles` — list role definitions (use the IDs when inviting users).
```json
{ "user_roles": [ { "id": 1, "name": "admin", "label": "Administrator",
  "is_admin": true, "can_edit": true, "can_create": true, "can_destroy": true, "billing": true, "wp_login": true } ] }
```
