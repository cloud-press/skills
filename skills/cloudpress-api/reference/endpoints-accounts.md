# Accounts, Users & API Keys

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### GET /api/about

Returns the deployment's release version, the calling identity, the public locations, the product catalog, and the available PHP versions. Accepts **any** valid token (no scope required).

```bash
curl -H "Authorization: Bearer $CLOUDPRESS_TOKEN" https://my.cloudpress.com/api/about
```

```json
{
  "version": "2026.08.01",
  "logged_in_as": "<user_guid>",
  "account_scoped": "<account_guid or null>",
  "locations": [ { "id": "pdx", "name": "Portland, OR" } ],
  "products": [ { "id": "basic", "name": "Basic", "description": "..." } ],
  "php": [ { "id": 1, "label": "<php variant label>", "is_default": true } ]
}
```

- `version` is the **deployment's release version** (`YYYY.MM.DD`), not an API version — it changes with every release, so don't branch on it.
- `locations` lists only locations that have a **public** region, so it is a subset of the locations that exist. `id` is the location's short name, `name` its display name.
- `products` is the **entire** product catalog, unfiltered. `id` is the product's **short name**, `name` its display name. Seeded short names are `lite`, `basic`, `pro`, `max` (WordPress), `cpanel_mini`, `cpanel_basic`, `cpanel_pro`, `cpanel_max` (cPanel) and `mail_5`, `mail_20`, `mail_50`, `mail_200`, `mail_500` (Mailspace); a deployment may define others.
- `php` comes from the platform's WordPress image catalog — `id` is that catalog's integer id and `label` its display label, so both are deployment data rather than fixed strings. `[]` when no versions are available.

The `pdx` / `basic` values above are this deployment's seeded catalog; read the real values from this endpoint rather than hardcoding them.

---

### Accounts

**Base route:** `/api/accounts` — **OAuth-blocked** (session/API-key only).

**Suspended workspaces.** Addressing a workspace that staff have suspended — by id on show, update, delete, its roles and its move, or as the `parent_account_guid` of a move — answers **`403`** `{"errors":["This workspace is suspended."],"code":"workspace_suspended"}` (staff are exempt). A credential bound to a suspended workspace is refused earlier with `401` `workspace_suspended` (see [Authentication](../SKILL.md#authentication)).

#### GET /api/accounts
List accounts the token's user can access. Returns `{ "accounts": [ ... ] }`, where each entry is the account object below **without** `account_roles` or `move` — only the single-account view adds those keys. Deleted workspaces (see `DELETE /api/accounts/:id`) are not listed.

#### GET /api/accounts/:id
View an account.

```json
{
  "account": {
    "id": "<guid>", "name": "Acme Corp",
    "reseller": false, "is_trial": false, "trial_start": null, "trial_end": null,
    "nameservers": [], "created_at": "...", "updated_at": "...",
    "parent_account": { "id": "<guid>", "name": "Parent" },
    "reseller_billing_plan": { "id": 1, "name": "default" },
    "account_roles": [ {
        "inherited_from": null,
        "created_at": "...", "updated_at": "...",
        "role": { "id": 1, "name": "account_admin", "label": "Account Admin",
          "is_admin": true, "can_edit": false, "can_create": false,
          "can_destroy": false, "billing": false, "wp_login": false },
        "user": { "id": "<guid>", "fname": "Jane", "lname": "Doe", "email": "jane@example.com",
          "account_brand_id": null, "locale": "en", "created_at": "...", "updated_at": "..." } } ]
  }
}
```

**`parent_account` and `reseller_billing_plan` are absent, not `null`.** When either does not apply the serializer stops emitting rather than writing `null`, and it stops for the rest of the account object:

| Account | `parent_account` | `reseller_billing_plan` |
|---------|------------------|-------------------------|
| Top-level (no parent) | **absent** | **absent** — dropped along with it, even when a plan is set |
| Sub-account, no reseller billing plan | present | **absent** |
| Sub-account with a reseller billing plan | present | present |

Test for key presence, not `=== null`. `account_roles` is emitted outside that object and is unaffected. `reseller_billing_plan.id` is a numeric plan id (not a guid).

**`move` — present only while a workspace move is in flight.** When a move of this workspace whose billing moves with it is open, or ended within the last 30 days without being applied, the single-account view carries a `move` key inside `account`; it is **absent** otherwise, including after the move applied (then `parent_account` already shows the new parent). It is not on the list view. A newer move replaces an older one.

```json
{ "account": { "...": "...", "move": { "guid": "<guid>", "status": "awaiting_payment", "cancelable": true } } }
```

| Field | Notes |
|-------|-------|
| `move.guid` | The move's guid. |
| `move.status` | `charging`, `requires_action`, `awaiting_payment`, `applying` (open) or `payment_failed`, `refunded`, `refund_failed` (ended, shown for 30 days). |
| `move.cancelable` | `true` when **you** may cancel it now with `DELETE /api/accounts/:account_id/move`. |

`account_roles` leaves out members whose access is inherited from a workspace you cannot view (a reseller's staff, for example); the same members are left out of the roles and users lists, and requesting one of them by id answers `404`.

A deleted workspace cannot be viewed: a user without staff access gets `404` with no body. A caller who can see it but may not view it gets `401` `{"errors":["Not authorized."],"code":"forbidden"}`.

#### POST /api/accounts
Create an account. Two modes:
- **Top-level** — no `X-Auth-Account`; requires admin user.
- **Sub-account** — `X-Auth-Account` = parent GUID; requires admin role on parent AND parent must be a reseller. The new sub-account is placed on the reseller's brand (the same brand a user created through `POST /api/users` gets).

**`201`** with the account object. **`401`** `{"errors":["Not authorized."],"code":"forbidden"}` when the caller is not an admin of the reseller named in `X-Auth-Account`, or (with no `X-Auth-Account`) is not an admin user. **`422`** `{"errors":["..."],"code":"account_invalid"}` when the account fails validation. **`422`** `inherit_billing_invalid` when `inherit_billing` is not a boolean; **`422`** `inherit_billing_requires_parent` when it is `true` for a top-level workspace (an admin caller with neither `X-Auth-Account` nor `parent_account_guid`). **`429`** `{"errors":["Too many workspaces created recently. Try again later."],"code":"rate_limited"}` when the calling user has created too many workspaces recently.

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `account.name` | String | Yes | Must not contain `://`, `www.` or `<` / `>` — such a name is refused with `422` `account_invalid`. The same rule applies on rename (`PATCH`). A domain-style name without those is allowed. |
| `account.inherit_billing` | Boolean | No | Default `false`: the new workspace pays for itself. `true`: it is billed to the workspace above it, on that workspace's plan. `"true"`/`"false"` and `"1"`/`"0"` are accepted; `null` counts as `false`. Fixed once the workspace exists. |

(`name` and `inherit_billing` are the only params accepted from non-admin callers. Admin callers may additionally set `is_trial`, `trial_start`, `trial_end`, `reseller`, `reseller_bill_trial`, `billing_plan_id`, `parent_account_guid`. `term` is **not** an accepted create/update param.)

#### PATCH /api/accounts/:id
Update the account's name, **or move it under a different parent workspace**. Requires edit permission. Returns **`202`** with the account object; **`401`** `forbidden` without edit permission; **`422`** `{"errors":["..."],"code":"account_invalid"}` on a validation failure. `account.inherit_billing` cannot be changed on an existing workspace: a value equal to the current one is ignored, a different one is refused **`422`** `inherit_billing_creation_only` before any move runs, and nothing changes (contact support to change who pays). Admin callers may additionally set `is_trial`, `trial_start`, `trial_end`, `reseller`, `reseller_bill_trial` and `billing_plan_id`; `parent_account_guid` is **not** accepted from them as a plain attribute here, it is the move parameter described next.

**Moving a workspace.** Send `account.parent_account_guid` with the new parent's guid; an empty string detaches the workspace to top level. Omitting it, or naming the current parent, is not a move. A move is evaluated **before** any other attribute in the request, and a refused move applies nothing. The caller must be an admin of the workspace's **current** parent (of the workspace itself when it has none) **and** of the **new** parent.

| Param | Type | Notes |
|-------|------|-------|
| `account.parent_account_guid` | String | New parent's guid, or `""` for top level. |
| `confirm_preview_digest` | String | The `preview_digest` from a `requires_confirmation` answer, to confirm that move. Also read from inside `account`. |
| `keep_access` | Boolean | Default `false`. A move removes the access of everyone whose role is inherited from a workspace the moved workspace leaves (`preview.access_lost`). When **you** are one of them, `true` gives you a direct role on the workspace instead. Top level, like `confirm_preview_digest` (also read from inside `account`). |
| `confirm_total_cents` | Integer | Optional, for a move whose billing moves: the `billing_quote.charge_total_cents` you reviewed. The move is refused `drift` if the total has since changed by more than 50 cents. |

A move that changes the billing plan or the brand, that moves billing, or that costs anyone access must be **confirmed**: the first request answers **`422`** `requires_confirmation` with a `preview` and `preview_digest`, and you repeat the same request with `confirm_preview_digest`. The digest covers who loses access, so if that list changes before you confirm you get `422` `preview_stale` (same body, fresh preview and digest). A move that changes who pays for subscriptions is applied once its payment succeeds: the confirm answers **`202`** `{ "move": { "guid": "<guid>", "status": "<status>" } }` instead of the account, and you follow it through `GET /api/accounts/:id` (`move`) or cancel it with `DELETE /api/accounts/:account_id/move`. Admin callers must send a move on its own (no other `account` attributes), or it is refused `move_must_be_submitted_alone`.

```json
{
  "errors": ["..."], "code": "requires_confirmation",
  "preview": {
    "parent_before": { "id": "<guid>", "name": "Old parent" },
    "parent_after": { "id": "<guid>", "name": "New parent" },
    "payer_before": { "id": "<guid>", "name": "..." }, "payer_after": { "id": "<guid>", "name": "..." },
    "billing_plan_before": { "id": 1, "name": "default" }, "billing_plan_after": { "id": 2, "name": "..." },
    "brand_before": { "id": "<guid>", "name": "..." }, "brand_after": { "id": "<guid>", "name": "..." },
    "inherit_billing": true,
    "billing": "none",
    "access_lost": [ { "user": { "id": "<user_guid>", "name": "Jane Doe", "email": "jane@example.com" },
                       "role": { "id": 1, "name": "account_admin", "label": "Account Admin" } } ]
  },
  "preview_digest": "<digest>"
}
```

Every `*_before` / `*_after` key is **absent** (not `null`) when it does not apply, and `billing_quote` is absent unless billing moves. `billing` is `none` or `required`; `access_lost` is `[]` when nobody loses access. When `billing` is `required`, `billing_quote` carries `currency`, `charge_subtotal_cents`, `tax_cents` (`null` when the tax is not yet known), `charge_total_cents` and `seats` (one entry per affected subscription).

| Status | `code` | Meaning |
|--------|--------|---------|
| `400` | `no_default_payment_method` | The workspace that would pay has no default payment method or billing address. |
| `401` | `forbidden` | No edit permission, or not an admin of both the current and the new parent. |
| `404` | — | No such workspace, or not one of yours. Empty body. |
| `422` | `unknown_parent` | `parent_account_guid` names no workspace you can reach. |
| `422` | `invalid_parent` | It cannot go there: itself, one of its own sub-workspaces, a deleted workspace, or where it already is. |
| `422` | `payer_locked` | The move would change who pays for the workspace; callers without the admin flag may not do that (contact support). Nothing changed. |
| `422` | `plan_locked` | The move would change the workspace's billing plan; callers without the admin flag may not do that (contact support). Nothing changed. |
| `422` | `manual_pay` | The workspace that would pay is on manual pay, so there is no payment method to charge; move it in the dashboard. |
| `422` | `requires_confirmation` / `preview_stale` | Review the `preview` and repeat with `confirm_preview_digest`. |
| `422` | `payer_invoice_open` / `uninvoiced_ledger_entries` | The move changes who pays, and the old or new payer (or a workspace inheriting billing through it) has an unpaid invoice (`payer_invoice_open`), or the moving workspaces have usage not yet invoiced (`uninvoiced_ledger_entries`). Pay or wait, then retry. Any payer change answers this on the **first** request (same body as `requires_confirmation`); a move whose billing moves answers it on the confirm. |
| `422` | `drift` | The total moved more than 50 cents from `confirm_total_cents`. |
| `422` | `move_in_progress` | This workspace is already being moved. |
| `422` | `move_must_be_submitted_alone` | Admin callers: the request carried other attributes. |
| `422` | `payer_in_dunning` | An invoice of the workspace paying now (or of a workspace inheriting billing through it) is overdue. |
| `422` | `billing_migration_unsupported`, `payer_not_billable`, `subscription_suspended`, `billing_in_progress`, `domain_renewal_due`, `billing_needs_reconciliation`, `mail_unbilled_source`, `unbilled_start_too_close` | The billing cannot move right now; the message says why. `unbilled_start_too_close`: billing for a never-billed service starts at midnight UTC on the 1st, less than 2 hours away; retry after midnight UTC. |
| `422` | `payment_failed` / `payment_requires_action` | The payment failed (nothing changed), or the bank wants it confirmed (finish in the portal). |
| `422` | `account_invalid` | The workspace failed validation. |
| `503` | `billing_unavailable` | The billing system could not be reached. |

All error bodies are `{ "errors": ["..."], "code": "..." }`.

#### DELETE /api/accounts/:id
Delete (archive) an **empty** workspace. Nothing is hard-deleted: invoices and the audit history are kept, and only CloudPress staff can restore it. Contents already pending deletion (sites, cPanel accounts, mailspaces) do not block. Requires an **admin role** on the workspace itself (direct or inherited) — the `can_destroy` role flag is not what gates this endpoint. Returns **`202`** with no body. Deleting revokes the workspace's OAuth tokens and removes its pending invitations.

| Status | `code` | Meaning |
|--------|--------|---------|
| `401` | `forbidden` | Not an admin of this workspace. |
| `401` | `last_workspace` | It is the caller's only remaining workspace (staff are exempt). |
| `404` | — | No such workspace, or not one of yours. Empty body. |
| `422` | `workspace_not_empty` | Remove the `blockers` first. |
| `422` | `move_in_progress` | A workspace move involving it is still open. |
| `422` | `already_archived` | Admin callers only: it is already deleted. |

`workspace_not_empty` adds a `blockers` array of `{ "code": "...", "count": <integer> }`, where `code` is one of `sub_workspaces`, `sites`, `cpanel_accounts`, `mailspaces`, `domain_registrations`, `dns_zones`, `domain_redirects`, `domains`, `subscriptions`, `invoices`, `dunning_cases`, `disputes`, `cart_checkouts`, `managed_users`, `tasks`, `reseller_billing_plan`. Error bodies are `{ "errors": ["..."], "code": "..." }`.

**Using a deleted workspace.** A user API key or OAuth token that resolves to a deleted workspace — a deleted `X-Auth-Account`, or an OAuth token issued for it — is refused with **`401`** `{"errors":["This workspace has been deleted."],"code":"workspace_archived"}`. Retrying cannot succeed.

#### DELETE /api/accounts/:account_id/move
Cancel the workspace's open move (see `move` on `GET /api/accounts/:id`) while it is still unpaid and waiting: its payment needs card authentication, or it has gone unconfirmed for 15 minutes. The charge is canceled, nothing is moved, and the move ends `payment_failed`. **OAuth-blocked.** Returns **`200`** `{ "move": { "guid": "<guid>", "status": "payment_failed" } }`.

| Status | `code` | Meaning |
|--------|--------|---------|
| `401` | `forbidden` | You may not make this move (an admin of the workspace it leaves and of the one it joins). |
| `404` | `no_open_move` | The workspace has no open move. |
| `404` | — | No such workspace, or not one of yours. Empty body. |
| `422` | `move_still_confirming` | The payment is still being confirmed; try again in a few minutes. |
| `422` | `move_not_cancelable` | The move is being applied, or a bank debit is being collected. |
| `422` | `payment_went_through` | The payment went through; the workspace is being moved. |
| `503` | `billing_unavailable` | The payment provider could not be reached; nothing was canceled. Retry. |

Check `move.cancelable` on the account first. Error bodies are `{ "errors": ["..."], "code": "..." }`.

---

### Account Roles

**Base route:** `/api/accounts/:account_id/roles` — requires admin on the account. **OAuth-blocked.**

`:user_id` is the **user's guid**: a role row is addressed by the user who holds it, not by the role row's own id. An unknown user, or a user with no role on this account, returns `404`.

- `GET /api/accounts/:account_id/roles` — list roles. Returns `{ "account_roles": [ <account role>, ... ] }`. Members whose access is inherited from a workspace you cannot view are left out of the list and answer `404` by id.
- `GET /api/accounts/:account_id/roles/:user_id` — view one user's role. Returns `{ "account_role": <account role> }`:
  ```json
  {
    "account_role": {
      "inherited_from": null,
      "created_at": "...", "updated_at": "...",
      "role": { "id": 1, "name": "account_admin", "label": "Account Admin",
        "is_admin": true, "can_edit": false, "can_create": false,
        "can_destroy": false, "billing": false, "wp_login": false },
      "user": { "id": "<user_guid>", "fname": "Jane", "lname": "Doe", "email": "jane@example.com",
        "account_brand_id": null, "locale": "en", "created_at": "...", "updated_at": "..." }
    }
  }
  ```
  `inherited_from` is the **guid of the account the role is inherited from**, or `null` when the role is held directly on this account. Each element of the list has exactly this shape, and `PATCH` returns it too.
- `POST /api/accounts/:account_id/roles` — invite a user by email. Returns **`202`**.
  ```json
  { "email": "user@example.com", "user_role_id": 2 }
  ```
  The invitee **does not have to be an existing user**: on a lookup miss an unverified user record is created for that address. Either way the call then creates an invitation and emails it — **no role row exists until the invitee accepts**, so the invited address does **not** appear in `GET .../roles` in the meantime, and `202` means "invitation sent", not "user added". Refused **`403`** `{"errors":["..."],"code":"email_unverified"}` when the inviting user's own email address is not verified. Other failures come back as `422 { "errors": ["..."] }` — for example `"Missing role"` when `user_role_id` matches no role, `"Missing user information"` when `email` is blank.
- `PATCH /api/accounts/:account_id/roles/:user_id` — change role. Returns **`200`** with the account-role object above; validation failure → `422 { "errors": [...] }`.
  ```json
  { "account_role": { "user_role_id": 3 } }
  ```
- `DELETE /api/accounts/:account_id/roles/:user_id` — remove user. **`202`**. Inherited role → **`422`** `"Unable to remove an inherited role."`

Use `GET /api/user_roles` for valid `user_role_id` values.

---

### API Keys

**Base route:** `/api/api_keys` — for the authenticated user. **OAuth-blocked.**

API keys are **created and edited in the dashboard, not through the API.** `POST /api/api_keys` and `PATCH /api/api_keys/:id` always answer **`403`** `{"errors":["API keys are created and edited in the portal."],"code":"portal_required"}` to any API-key caller, so a key cannot mint a successor or change another key's IP allowlist. Listing, viewing and deleting stay available:

- `GET /api/api_keys` — list (no token value)
- `GET /api/api_keys/:id` — view (no token value)
- `DELETE /api/api_keys/:id` — delete. Returns **`202`**.
- `POST /api/api_keys`, `PATCH /api/api_keys/:id` — **`403`** `portal_required`, always.

Every key object carries `id`, `name`, `created_at`, `updated_at` and `allowed_ips`; the secret token is never returned by the API. **`allowed_ips`** is an array of IPv4/IPv6 addresses or CIDR ranges the key may be used from; `[]` means any address may use it.

---

### Subscriptions

**Base route:** `/api/subscriptions` — **requires `X-Auth-Account`**; scope `billing:read`, plus billing-view rights on the workspace (otherwise **`403`** `{"errors":["Not Authorized"],"code":"not_authorized"}`).
```json
{
  "subscription": { "id": "<guid>", "status": "active", "created_at": "...", "updated_at": "...",
    "price": { "amount_cents": 1000, "term": "monthly" },
    "run_rate": { "cents": 3000, "currency_iso": "USD" },
    "annual_run_rate": { "cents": 36000, "currency_iso": "USD" },
    "sites": [ { "id": "<guid>", "name": "my-site", "created_at": "...", "updated_at": "...",
      "primary_domain": "my-site.example.com", "location": "pdx", "package": "Basic",
      "dunning_suspended": false, "pending_delete": false, "delete_scheduled_at": null } ],
    "product": { "id": "basic", "name": "Basic" } }
}
```

- **`annual_run_rate` is what the subscription costs per year** at today's catalog price, annualized from its own `term` (a monthly price counts twelve times, an annual price once). It covers hosting, domains (renewal plus local contact) and mail, and does **not** reflect promotion codes. It serializes as `{"cents": <integer>, "currency_iso": "<ISO-4217>"}` and is `0` cents while the subscription is inactive, or while the account is in trial or suspended. Prefer it over `run_rate`.
- **`run_rate` is deprecated — use `annual_run_rate`.** It is an object, not an integer, with the same `{"cents": <integer>, "currency_iso": "<ISO-4217>"}` shape: provisioned hosting units times the subscription's price for **one term, unlabeled** (so a monthly and an annual subscription are not comparable) — `0` cents while the subscription is inactive, while the account is in trial, or when no price is set. The neighbouring `price.amount_cents` *is* a plain integer; the two fields are shaped differently, so don't read them the same way.
- `price` is always present as an object, but both `amount_cents` and `term` are `null` when the subscription has no price.
- **`package` and `product.id` are different vocabularies.** `package` is the site's product **display name** (`"Basic"`, `"Pro"`) and is `null` when the site has no subscription or product. `product.id` is the product's **short name** (`"basic"`). Never compare or substitute one for the other; short names are what other endpoints accept as identifiers.
- `pending_delete` / `delete_scheduled_at` — a soft-deleted ("pending delete") site stays in this list; `delete_scheduled_at` is the frozen purge date and is `null` for a live site.
- `location` is the location's short name. `primary_domain` is the site's attached hostname when it has one, otherwise the platform-assigned default hostname (deployment-specific — the value above is a placeholder).

---

### Upcoming Charges

`GET /api/billing/upcoming_charges` — what will be added to the workspace's **next invoice**. **Requires `X-Auth-Account`** (`400` `missing_account` without it); scope `billing:read`. Needs a billing role: otherwise **`403`** `{"errors":["Not Authorized"],"code":"not_authorized"}`.

```bash
curl -H "Authorization: Bearer $CLOUDPRESS_TOKEN" -H "X-Auth-Account: $ACCOUNT_ID" \
  https://my.cloudpress.com/api/billing/upcoming_charges
```

```json
{
  "currencies": [ {
    "currency": "EUR",
    "subtotal_cents": 1000, "tax_estimate_cents": 210, "total_cents": 1210,
    "estimated_invoice_on": "2026-12-01",
    "estimate_reason": "next_run",
    "sections": {
      "lines": [ {
        "account": { "id": "<guid>", "name": "Acme Corp" },
        "description": "...", "currency": "EUR",
        "amount_cents": 1000, "discount_cents": 0, "net_cents": 1000,
        "tax_estimate_cents": 210, "tax_behavior": "exclusive", "quantity": 1,
        "period_start": "...", "period_end": "...", "order_id": 123,
        "kind": "order_line", "state": "pending", "created_at": "..."
      } ],
      "credits": [], "waiting": [], "under_review": [], "invoicing_now": []
    }
  } ],
  "headroom": { "currency": "EUR", "available_cents": 50000 },
  "payment": { "mode": "card", "default_payment_method_present": true, "payable_days": null },
  "warnings": []
}
```

- **One `currencies` entry per currency** with uninvoiced rows; `[]` when there are none. `subtotal_cents`, `tax_estimate_cents` and `total_cents` cover **only** the `lines` and `credits` sections (tax on `tax_behavior: "inclusive"` rows is not added again). The tax figure is an estimate.
- **`sections`** always has all five keys, each an array of rows (empty when none): `lines` — charges that will be on the next invoice; `credits` — credits (negative amounts) that will be on it; `waiting` — rows not yet eligible for it; `under_review` — rows flagged for review and not yet resolved; `invoicing_now` — rows already being invoiced. Rows are ordered by workspace name, then creation time. Each row's `account` is the workspace the row belongs to, `currency` repeats the entry's currency, and `net_cents` is `amount_cents - discount_cents`. `kind` is one of `order_line`, `seat_change`, `seat_credit`, `early_cancellation`, `reversal`; `state` is `pending` or `batching`; `tax_behavior` is `exclusive`, `inclusive` or `null`; `quantity` is `1`. `order_id` is an integer or `null`.
- **`estimated_invoice_on`** is an ISO date, or `null` when no date can be estimated yet. `estimate_reason` says why: `now` (an invoice run is already open), `after_setup` (nothing is eligible yet), `bank_transfer`, `manual_pay` (the workspace pays each invoice itself), `payment_method_missing` (a card payer with no default payment method) or `next_run`.
- **`headroom`** is the room left to order on invoice, `{ "currency", "available_cents" }` (never negative), and is `null` when the view is limited to one workspace (below) and whenever ordering on invoice is not available.
- **`payment`** is `{ "mode", "default_payment_method_present", "payable_days" }`: `mode` is `card`, `bank_transfer` or `manual_pay` (the workspace pays each invoice itself), and `payable_days` is the number of days until an invoice is due for `bank_transfer` and `manual_pay` and `null` for `card`. It is `null` in the limited view.
- **`warnings`** is an array of strings, currently `payment_method_missing` (a card payer with rows to bill and no default payment method — the invoice run will fail until one is saved); `[]` in the limited view.

**Two views.** A caller with a billing role on the **billing workspace** sees every workspace billed through it, plus `headroom` and `payment`. A caller whose billing role is only on a workspace that is billed through another sees **only that workspace's rows**, and `headroom`, `payment` are `null` and `warnings` is `[]`.

---

### Users

**Base route:** `/api/users` — **requires `X-Auth-Account`** + admin on the account; the account must be a **reseller** (`422 "Must have reseller permissions"` on create/update/delete otherwise). **OAuth-blocked.**

- `GET /api/users` — list; `GET /api/users/:id` — view (fields include `account_brand_id`, `locale`). Users whose access is inherited from a workspace you cannot view are left out of the list and answer `404` by id.
- `POST /api/users` — create a sub-user. Rejected with `422` when the **calling user** is a CloudPress staff administrator — the guard is on who is calling, not on which account is targeted.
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
- `PATCH /api/users/:id` / `DELETE /api/users/:id` — never permitted, but `401` from the action itself is only the **last** of several outcomes. In order: no `X-Auth-Account` → **`400`** `{"errors":["Missing X-Auth-Account"],"code":"missing_account"}`; caller is not an admin on the account → **`401`**; unknown user id → **`404`**; account is not a reseller → **`422`** `"Must have reseller permissions"`; only a request that passes all of those reaches the action and gets **`401`**.

---

### User Roles

`GET /api/user_roles` — list role definitions (use the IDs when inviting users). **OAuth-blocked**: this endpoint declares no scope, so an OAuth token gets `403 {"error":"insufficient_scope","error_description":"endpoint not available via OAuth"}`. Session or API-key credentials only.

```json
{ "user_roles": [
  { "id": 1, "name": "account_admin", "label": "Account Admin",
    "is_admin": true, "can_edit": false, "can_create": false, "can_destroy": false, "billing": false, "wp_login": false },
  { "id": 2, "name": "site_admin", "label": "Site Admin",
    "is_admin": false, "can_edit": true, "can_create": true, "can_destroy": true, "billing": true, "wp_login": false }
] }
```

The seeded roles and their flags:

| `name` | `label` | `is_admin` | `can_edit` | `can_create` | `can_destroy` | `billing` | `wp_login` |
|--------|---------|-----------|-----------|-------------|--------------|----------|-----------|
| `account_admin` | Account Admin | `true` | `false` | `false` | `false` | `false` | `false` |
| `site_admin` | Site Admin | `false` | `true` | `true` | `true` | `true` | `false` |
| `site_manager` | Site Manager | `false` | `true` | `false` | `false` | `false` | `false` |
| `site_viewer` | Site Viewer | `false` | `false` | `false` | `false` | `false` | `false` |
| `billing_manager` | Billing Manager | `false` | `false` | `false` | `false` | `true` | `false` |

`is_admin` is a superset, not a peer of the other flags: every permission check passes for an `is_admin` role regardless of the `false`s next to it — which is why `account_admin` needs none of them. **No seeded role sets `wp_login: true`.** A deployment can seed different roles and the `id`s are database ids rather than stable constants, so read this endpoint instead of hardcoding either.
