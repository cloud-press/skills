# Changelog

All notable changes to the CloudPress agent skills are documented in this file.

Versions are `YYYY.M.PATCH` — the year and month a release was published, plus a
counter for further releases within that month. A version does **not** encode
which CloudPress platform release its API reference describes; that is recorded
separately, near the top of `skills/cloudpress-api/SKILL.md`, and is called out
in each entry below.

## [2026.12.0] - 2026-12-07

Suspended-workspace and unverified-email refusals, CDN settings, domain redirects, scope
narrowing, MCP argument validation, and a batch of new refusal codes.

**API reference verified against CloudPress platform release 2026.12.3.**

### Added

- **Suspended users and workspaces**: `401` `user_suspended` / `workspace_suspended` for
  keys and tokens bound to one, `403` `workspace_suspended` when a request names a suspended
  workspace by id, and suspended workspaces' domains, zones and mailspaces drop out of lists.
- **Unverified email**: `403` `email_unverified` on checkout, plan resize, Mailspace and cPanel
  orders and resizes, registrant change and role invitations.
- **CDN settings** (`reference/endpoints-cdn.md`): `GET` / `PATCH /api/sites/:id/cdn/settings`
  (blocked countries, regions served, error pages, Optimizer tuning), plus the MCP tools
  `get_cdn_settings` and `update_cdn_settings`.
- **Edge rules**: customer-only rules, `action_not_offered`, `reserved_description`,
  `invalid_edge_rule` and `invalid_edge_rule_id`.
- **Domain redirects**: `hostname_redirected`, `record_managed_by_redirect`, and zone and
  workspace delete blockers.
- **Checkout re-pricing**: `prices_changed`, `reprice_failed`, `resize_cart_mixed`,
  `resize_shared_subscription`, and the site resize codes `resize_in_progress`,
  `site_resize_unavailable`, `site_resize_failed`.
- **Callbacks**: `422` `callback_url_refused` for non-https, credentialed or private URLs.
- **Domains**: `renewal_unpaid`, `renewal_in_progress`, `recovery_transfer_pending`,
  contact `ignored_fields`, and resend-verification refusals.
- **Site domains**: takeover codes and the `202` `takeover_queued` shape.
- **DNS**: `zone_rate_limited`, `invalid_zone`, `record_type_not_allowed`.
- **OAuth**: granted scopes are narrowed to the user's role.
- **MCP server** (`reference/mcp-server.md`): tool arguments are validated against their input
  schema, with one error line per problem; the catalog now lists 75 tools.
- **Mail rules** (`reference/endpoints-mailboxes.md`): code mode (`/mail_rules/code`), `match_type`
  `always`, writable `header` conditions, the `redirect_budget` shared with forwarding, `409`
  `code_mode` on rule writes, and vacation `code_expansion`.
- **Forwarding**: several addresses per mailbox (`addresses`, `max_addresses`, `too_many_addresses`).
- **Deleted mail**: archived items include group mail and need edit access to read.
- **Orders**: `ignored_fields` for the billing contact, `order_not_cancellable`,
  `promo_code_covers_nothing`; a Mailspace joining a subscription is an ordinary priced line.
- **cPanel**: `hostname_redirected` on create and add-domain.

### Changed

- **cPanel**: changing the password needs edit access instead of a billing role.
- **Mailspace lists**: alias, group, mailing-list and mailbox lists are no longer described as
  silently capped; domain verification `GET` answers `200` after provisioning.
- **API keys**: creating or editing a key through the API always answers `403` `portal_required`;
  list, view and delete remain.
- **Shield**: `plan_type` is no longer accepted; turning on `whitelabel_response_pages` needs a
  premium package.
- **Domains**: `epp_code`, `transfer_out` and `push_transfer` need a billing role.
- **Sites**: `ssh.password` is returned only to users who can edit the site.

## [2026.11.2] - 2026-11-27

Shield known-bot controls, a quote endpoint for orders, billing-permission refusals, and
MCP backup and known-bot tools.

**API reference verified against CloudPress platform release 2026.11.20.**

### Added

- **Shield known bots** (`reference/endpoints-shield.md`): read and set per-category and
  per-bot actions for known crawlers, and reset them to their defaults.
- **Price an order without placing it** (`reference/endpoints-orders.md`):
  `POST /api/orders/quote`, plus the combined-order body (`domains`, contact fields,
  `mailspace`, `promo_code`) and its new error codes.
- **Domain contact requirements** (`reference/endpoints-domains.md`):
  `GET /api/domains/contact_requirements`, extra-property handling on contacts and
  registrations, and new `renew_now` outcomes and codes.
- **Manual-pay workspaces**: `manual_pay` payment mode, and the `manual_pay` and
  `billing_details_incomplete` checkout refusals.
- **Billing visibility**: price and fee fields are omitted, and billing-restricted reads
  and writes answer `403` `not_authorized` / `billing_permission_required`, for callers
  without billing rights.
- **Workspaces**: `inherit_billing` on create, and new service-move refusal codes.
- **Mailspace**: `catch_all_address` on domains, `catch_all_target` and
  `catch_all_unavailable` refusals, and `password_too_weak` on mailbox writes.
- **MCP server** (`reference/mcp-server.md`): six new tools (`list_site_backups`,
  `create_site_backup`, `get_known_bots`, `update_known_bot`, `update_known_bot_category`,
  `reset_known_bots`); the catalog now lists 73.

### Changed

- **cPanel**: account usernames may contain dots; added `domain_registered_elsewhere`;
  billing checks cover the paying workspace.

### Removed

- **Billing webhooks** (`reference/webhooks.md`) are no longer documented. Per-order
  completion callbacks are unchanged.

## [2026.11.1] - 2026-11-04

Why a domain order failed, four new checkout refusals, and cPanel main domains that no
longer have to belong to the workspace.

**API reference verified against CloudPress platform release 2026.11.4.**

### Added

- **Why a domain order failed** (`reference/endpoints-orders.md`): orders on index and show
  carry `failure_reason` — `{ code, message }` for a failed registration or transfer the
  registrar refused for an explained reason (`invalid_authcode`, `transfer_prohibited`,
  `invalid_contact`, `already_registered`, `nameserver_not_found`), `null` otherwise.
  `message` follows `Accept-Language` (English, or Dutch for `nl`).
- **Blocked checkout refusals**: `422` `postpay_pay_open_invoices` (with `invoices` for
  billing managers), `postpay_contact_support`, `postpay_payment_in_progress` and
  `postpay_add_payment_method`, each with `reason` and `remediation`. No order is placed;
  retry once the cause is cleared. Returned by every paid endpoint that answers with the
  cart envelope.
- **cPanel domains**: adding a domain answers `422 main_domain_temporary` while the account
  still has its temporary main domain; removing a temporary domain answers
  `422 temporary_domain_not_removable`.
- **Mail domain DNS**: per-row `notes` add `cpanel_filter` and `outranked`; the old cPanel
  mail filter MX makes the MX verdict `mismatch` at any preference.

### Changed

- **cPanel orders**: `domain` accepts any existing domain, registered with CloudPress or
  elsewhere. `domain_not_owned` is no longer returned; an invalid name answers
  `400 invalid_domain`. Omitting `domain` gives the account a temporary domain.

### Fixed

- `all_detected` on mail domain DNS counts `warning` and `suboptimal` rows as detected, as
  `detected` does; the reference said every row had to be `ok`.

## [2026.11.0] - 2026-11-03

Brings the reference up to date with everything the platform shipped from late August
through early November: payment lanes at checkout, workspace moves and deletion,
upcoming charges, mailbox forwarding, SSH credential regeneration, server-status
refusals, and a re-check of the CDN, Shield and Tasks references.

**API reference verified against CloudPress platform release 2026.11.3.**

### Added

- **Payment lanes at checkout** (`reference/endpoints-orders.md` → *Payment lanes and
  refusal codes*). An order may be charged to a card up front, billed on a later invoice
  (post-pay) or paid by bank transfer. CloudPress decides the lane per order; the response
  says which one was taken (`payment.mode`, `payment.invoice_date`, `payment.method`, the
  bank-transfer fields, and a top-level `billing` object on a post-pay `202`). New
  `payment.status` values `awaiting_bank_transfer` and `on_next_invoice`, and the full list
  of up-front refusal codes (`billing_permission_required`, `outstanding_balance_exceeded`,
  `instant_payment_method_required`, `postpay_busy`, `bank_transfer_in_progress`, …).
  Applies to orders, domain orders, site plan changes, cPanel orders and resizes, Mailspace
  purchases and resizes, and the paid registrant change.
- **Upcoming charges**: `GET /api/billing/upcoming_charges` (`billing:read`) and the MCP
  tool `get_upcoming_charges` (the server now has 67 tools).
- **Workspace moves**: `PATCH /api/accounts/:id` can re-parent a workspace with a
  confirmation preview; `GET /api/accounts/:id` reports an open `move`;
  `DELETE /api/accounts/:account_id/move` cancels an unpaid one.
- **Mailbox forwarding**: `GET /api/mailspace/:id/forwardings` and
  `GET`/`PATCH`/`DELETE .../forwardings/:mailbox_id`. Mail rules and forwarding refuse
  forwarding loops (`forwarding_loop`).
- **SSH credential regeneration**: `POST /api/sites/:id/ssh/regenerate` (`202` with the
  task; one run per 5 minutes per site).
- **Server status**: `node_status` on sites (region rollup on the list, per site on show)
  and `ssh_status` on site show. Backups, exports, restores, SSH regeneration, SSO and the
  cache endpoints answer `409 node_maintenance` / `node_offline` while the site's server is
  unavailable; a restart during maintenance is held and answers `202` with `deferred: true`.
- **Domain registrations**: `POST /api/domain_registrations/:id/renew_now`; new fields
  `opt_out_deadline_at`, `renewal_invoice_on`, `auto_renew_enable_blocked` and
  `renew_now_available`; auto-renew toggles return a `settlement`; a held registration
  refuses changes with `422 domain_import_held`. Domain orders accept `nameserver_mode` /
  `nameservers`.
- **cPanel**: `PATCH .../domains/:id` changes a domain's document root; the domains list
  returns `document_root`; adding a domain accepts `connect_method`, `mail`,
  `replace_records` and `approved_conflicts` and can answer `conflicts_found`; account rows
  carry `kind` (`hosting` / `mail_only`) and a new `unavailable` state.
- **API keys** accept and return an `allowed_ips` list (single hosts or CIDR ranges).
- **Subscriptions** return `annual_run_rate`; `run_rate` is deprecated.
- **Mail domains** report `conflicts`, `released`, `dns_setup`, a managed-zone `mx`
  verdict, per-row `notes`, and new `dns_state` and row `status` values; `dns_check` can
  answer `503 dns_unreadable`. Mailspace show returns `webmail_ready`.
- **DNS**: TLSA records are creatable; SVCB/HTTPS values are returned in presentation form.

### Changed

- **Authentication**: a credential for a deleted workspace gets `401 workspace_archived`;
  a header-less user key whose every account is a trial gets `403 trial_account`; during
  platform maintenance the API and `/mcp` answer `503 maintenance` with `Retry-After`.
- `DELETE /api/accounts/:id` now archives an empty workspace, needs an admin role on it,
  and refuses with typed codes (`forbidden`, `last_workspace`, `workspace_not_empty` with
  `blockers`, `move_in_progress`). Account errors carry a `code`.
- The dunning `402` body's `invoice.hosted_url` is `null` while a payment is processing.
- Every endpoint under `/api/mailspace/:id/` can answer `503 mailspace_server_mismatch`;
  Mailspace purchase and resize need billing permission (`403 not_authorized`).
- Disabling a cache layer needs edit permission, not the destroy role. Custom WAF rule
  names and descriptions are validated (`422 invalid_input`); rate-limit and custom-rule
  updates clear an omitted description.
- The cPanel account list is no longer capped at 500 accounts, and mail-only accounts are
  listed. Removing any cPanel domain now cleans up the DNS records CloudPress created.
- Completion callbacks: `data` can be `null`, `success` is `true` only for `OK`, and each
  terminal transition sends its own delivery.

### Removed

- The inbound task and CDN-cache webhook endpoints are no longer documented; they are not
  customer endpoints.

## [2026.8.1] - 2026-08-20

Adds three product surfaces to the reference — **cPanel hosting**, **Mailspace mail
hosting** (buying one *and* managing everything inside it), and a WordPress site's
**transactional email** — plus backup exports, and corrects reference content that
shipped in 2026.8.0.

**API reference verified against CloudPress platform release 2026.08.01.**

> This release documents platform release 2026.08.01, which is **not yet live**. The
> cPanel, Mailspace and transactional-email endpoints, the three new OAuth scopes, and
> the `missing_account` and `domain_availability_unknown` error codes all ship with it.
> Everything else below is already in production.
>
> Nothing was published between 2026.8.0 and this release, so if you are upgrading, you
> are getting all of the below in one step.

### Added

- **cPanel hosting** (`reference/endpoints-cpanel.md`, new). Account list/show,
  ordering, package resizes, cancellation, immediate purge, control-panel
  password changes, one-time control-panel login sessions, and per-account domain
  management (aliases, subdomains, add-on domains) with the per-kind usage and
  limit counters. Includes the availability gate (`cpanel_not_enabled`), the
  full error-code table per endpoint, the 500-account listing ceiling, and the
  role each operation requires — evaluated on the *owning* account, not on
  `X-Auth-Account`.
- **Mailspace mail hosting** (`reference/endpoints-orders.md`). Purchase, resize,
  soft-delete, the domain-ownership TXT verification block, and the hold
  semantics that edit access does not override.
- **Mailspace mail management** — three new reference files, ~61 endpoints, all on the
  `mailspace:read` / `mailspace:write` scopes above:
  - `reference/endpoints-mailboxes.md` — mailboxes (keyed by guid, not address),
    app passwords, mail rules (including `toggle`, `move` and `adopt`), vacation
    responses, purged-mailbox recovery, and archived deleted mail. Covers the
    irreversible `force_delete` and its `409 not_pending_deletion` precondition, and the
    `download` route, which returns raw `message/rfc822` rather than JSON.
  - `reference/endpoints-mail-routing.md` — aliases (keyed by **address**), groups and
    mailing lists (keyed by the mail server's principal id), masked emails, and the
    delivery-logs endpoint. `GET /groups` has **two** `503`s and the code says which read
    failed: `groups_unavailable` for the group list, `group_members_unavailable` for the
    member tally alone. The `q` filter matches the address and the **description** on both
    groups and mailing lists — the same two fields, with the same predicate. The logs endpoint returns `incoming`, `outgoing`, `queue` and
    `issues` under **separate** keys because they have different upstream availability —
    documented so that "trace data not licensed" stays distinguishable from "no mail
    problems".
  - `reference/endpoints-mailspace.md` — mail domains and their required DNS records,
    both ownership-verification surfaces (the primary domain's runs *before*
    provisioning), and the permanent purge. `PATCH .../domains/:name` treats
    `description` as **three-way**: omit the key to leave it untouched, send `""` to clear
    it, send a value to set it. DNS record **values are returned live in the
    response** and the file says to publish them verbatim rather than hardcoding them.
- **Transactional site email** (`reference/endpoints-sites.md`) — overview, sender
  settings, suspension, sender-DNS check, send logs, and mail metrics at
  `/api/sites/:site_id/mail`. Two behaviours that the HTTP verb actively misleads on:
  the suspension endpoint is a `DELETE` that **lifts** a hold, and the overview mounts at
  `/mail` with no `/overview` segment.
- **Backup exports** (`reference/endpoints-sites.md`). Request an archive export
  and poll for the short-lived presigned download URL, including why both the
  request *and* the status read are gated as `sites:write`.
- **Three OAuth scopes:** `mailspace:read`, `mailspace:write`, and `cpanel:read`.
  Documented alongside the fact that there is deliberately no `cpanel:write` —
  every cPanel write is OAuth-blocked and needs a session or API-key credential.
  Two consequences are called out explicitly, because neither is obvious from the scope
  name:
  - **They spend money.** `mailspace:write` and `sites:write` each reach an endpoint that
    builds a cart and charges the account off-session, so an OAuth token holding either
    can spend money. This does **not** generalise from the absence of a `billing:write`.
  - **`mailspace:*` reaches mail itself, not just subscription metadata.**
    `mailspace:read` reads delivery logs and downloads raw archived messages;
    `mailspace:write` reaches mailbox force-delete and the immediate purge of a
    soft-deleted mailspace. There is no narrower mail scope to request instead.
- **The gate chain for everything nested under `/api/mailspace/:id`** — the order, the
  code for each (`stalwart_unavailable` 503, `not_authorized` 403, `mailspace_suspended`
  403, `pending_delete` 403, `not_provisioned` 409), and which are decided on the HTTP
  verb rather than the action name. `not_authorized` and `pending_delete` are verb-gated,
  so reads stay available on a soft-deleted mailspace; `mailspace_suspended` is **not**,
  and refuses reads too despite a message saying "cannot be modified". Two deliberate
  exceptions: purge does not apply `pending_delete` (soft-deleted is its precondition) and
  primary-domain verification does not apply `not_provisioned`.
- **The mailspace read-failure convention, documented as a cross-cutting rule.** Every
  index inside a mailspace reads the mail server live, and a read that could not be
  *performed* answers **`503` under a per-resource code** — `mailboxes_unavailable`,
  `domains_unavailable`, `aliases_unavailable`, `groups_unavailable`,
  `mailing_lists_unavailable`, `archived_items_unavailable`,
  `purged_mailboxes_unavailable` — rather than a `200` carrying an empty collection. The
  consequence is the reason it is in `SKILL.md` rather than only per endpoint: **an empty
  array on those endpoints means the mail server was asked**, so a client may reconcile its
  own state against it. It is honesty about the read, not completeness — the 500-row caps
  still truncate silently, and `purged_mailboxes` applies its cap server-wide before tenant
  filtering, so an empty list there is still not proof the mail is gone. The exceptions are
  enumerated rather than left to inference — mail rules answer
  `422 mail_rules_unavailable`, and the app-password list, masked emails, delivery logs and
  the by-id group / mailing-list lookups are still tolerant.
- **`503` on a mailspace *write* answers one of two opposite questions**, and the skill
  now says which per code. `restore_unavailable` (purged-mailbox restore) and
  `archived_item_lookup_unavailable` mean **nothing was attempted**. `restore_unconfirmed`
  and `delete_unconfirmed` (archived mail) and `aliases_unavailable` on an alias write
  mean the request went out and its **fate is unknown** — re-read before retrying, and
  especially so for `delete_unconfirmed`, where the erase is irreversible.
  `delete_unavailable` on mailbox force-delete is a third case: the mailbox is gone and
  what could not be established is whether its mail is still recoverable. A `422` is the
  only answer that means the mail server replied and refused.
- **New codes and async shapes on the mail surface:** `400 invalid_days` (a non-numeric
  `days` on mail metrics), `409 already_provisioned` (a verification retry on a mailspace
  already set up), `409 not_recoverable` covering the terminal "the mail server has
  already erased this account" branch of a purged-mailbox restore (so `422 restore_failed`
  means only that the server refused, and is retryable), `503`
  `archived_item_lookup_unavailable`, `restore_unconfirmed` and `delete_unconfirmed` on
  the archived-mail by-id routes, and two `202` shapes: the primary-domain verification
  returns the verification block (poll the same path until `state` is `"provisioned"`),
  and the site mail DNS check returns `{"status":"queued"}` with nothing to poll. Also:
  `download_unavailable` on an archived-mail download carries **two statuses** — `404`
  when the mail server answered that the message is gone (terminal), `503` for any other
  read failure (retriable) — and `X-Auth-Account` is **not** required on the nested
  mailspace routes even though `POST /api/mailspace` requires it.
- **`list_site_tasks` MCP tool** (66 tools total), with the pagination difference
  from its REST counterpart called out.
- **cPanel billing webhooks** (`reference/webhooks.md`). A third outbound payload
  block, `cpanel_account_link`, with `created` / `resized` / `owner_change` /
  `deleted`. Because `action` strings are reused across resource kinds, the file
  now says explicitly: route on the resource block, never on `action` alone.

### Changed

- **Task `labels` are redacted and `performed_by` is masked.** Keys beginning
  `callback_` are stripped, so a callback URL and its `Authorization` value can
  never be read back from a task. Platform automation reports
  `{id: null, name: "System"}` and CloudPress staff `{id: null, name: "Support"}`
  — a null `performed_by.id` is meaningful, not missing data. Applies to the REST
  endpoints and the MCP tool alike.
- **`POST /api/sites/:site_id/domains` documented as "connect a domain."** It
  attaches the domain as the site's primary only when the site has none, and as an
  alias otherwise. Adds the `replace_records` parameter and the four error codes
  the endpoint now returns (`domain_blank`, `conflicts_found` — which carries a
  `conflicts` array — `hostname_in_use`, `invalid_domain`).
- **DNS writes state their role gates.** Zone update requires edit access and
  zone delete requires destroy access (both `403` `forbidden`), as do record
  create, update and delete.
- **`400 missing_account`** accompanies the `Missing X-Auth-Account` error body on
  the endpoints that enforce the header — the list is enumerated in `SKILL.md`,
  and `POST /api/dns_zones` is a deliberate exception that returns the same
  message with no `code` key. Per-site task `404`s carry `code: "unknown_task"`;
  the global task endpoints return an empty `404` body instead.
- **`429` no longer always means an empty body.** 2026.8.0 documented the rate-limit
  response as empty; that is true of the global 600-per-10-minutes limit, but two
  per-endpoint DNS-check limiters (one run per 5 minutes) return
  `{"errors":[...],"code":"rate_limited"}` — the mailspace DNS check per domain, and the
  site mail DNS check per site, which shares its limiter with the control panel.

### Fixed

- **Corrections to reference content that shipped in 2026.8.0.** Every page was
  re-derived against the platform source; the following were wrong before and are
  worth checking if you built against them:
  - `POST /api/sites/:site_id/domains/request_certificate` never had a `wildcard`
    parameter, and the certificate status response has no `wildcard` field.
    Wildcard certificates are not supported by that flow.
  - The domain availability check returns the registration price as **`price`**,
    not `create_price`.
  - The CDN metrics response keys the cache hit rate as **`CacheHitRate`**, not
    `CacheHitRatio`. Its bandwidth figures are raw **bytes** — the control panel's
    KB conversion and hit-rate rounding are not applied to the API response.
  - Shield activation reports a missing pull zone as **`shield_not_active`**;
    `cdn_not_active` never appears anywhere in the Shield path.
  - `POST /api/sites/:site_id/metrics/*` and `POST /api/sites/:site_id/metrics/cdn`
    require **site edit permission** in addition to `sites:read`.
  - The rate limit is keyed per **client IP** and counted per **resource group**,
    not per credential across all of `/api`.
  - Example values that did not correspond to anything real have been replaced
    throughout — nameserver hostnames (never hardcode them; read the pair from the
    response), Mailspace package keys, location and plan identifiers, and example
    domains. A site's `package` field carries the product **display** name; the
    short name is what requests take.
  - `202` responses do **not** uniformly carry a task reference. The complete set
    of `202` shapes is now enumerated in `SKILL.md`.
  - Index endpoints do **not** uniformly paginate; the five that do are named.
- **`422 domain_availability_unknown` on domain orders.** A failed availability
  check is no longer reported as `domain_unavailable`. The distinction matters:
  one is a claim that the name is taken, the other is no claim at all and should
  be retried rather than shown to a customer as unavailable.

## [2026.8.0] - 2026-08-17

Initial public release. The `cloudpress-api` skill was previously distributed by
hand; this is the first version installable from the Claude Code plugin
marketplace, from npm, and as a GitHub Release asset.

**API reference verified against CloudPress platform release 2026.07.01.**

### Added

- **`cloudpress-api` skill.** Reference for the CloudPress REST API: base URL and
  conventions, authentication (session tokens, API keys, OAuth 2.1 access tokens
  and scopes), the authorization and account/role/brand model, error responses,
  async task and registrar-process patterns, rate limiting, and pagination.
- **Endpoint reference** covering sites, orders and carts, domains and domain
  registration, DNS zones and records, backups and restores, CDN, cache, edge
  rules and logs, Shield (WAF, DDoS, bots), SSO, metrics, tasks, accounts, users
  and roles, and API keys.
- **CloudPress MCP server documentation.** Connecting an MCP client, the OAuth
  audience binding, the JSON-RPC protocol, and the tool catalog.
- **Outbound billing webhooks.** Site subscription and domain-registration
  lifecycle events, with payload shapes and delivery semantics.
- **Feature and plan gating**, documented per mechanism so a status code maps to
  one cause: the `domain-registration` feature flag (503), Shield plan
  entitlement (403), unprovisioned CDN or Shield (409), unpaid invoices (402),
  and upstream provider failures (502/503).

### Packaging

- **Claude Code plugin.** `/plugin marketplace add cloud-press/skills`, then
  install `cloudpress-api`.
- **npm installer.** `npx @cloud-press/skills` writes the skill for Claude Code,
  Cursor, Codex, opencode, or a generic `AGENTS.md` agent. It reports what it
  will write before writing, refuses to follow symlinks, and skips targets the
  Claude Code plugin already provides.
- **Zip asset** attached to each GitHub Release, for uploading the skill to
  claude.ai and Claude Desktop.
- Progressive disclosure: a router `SKILL.md` with the always-relevant material,
  and ten on-demand `reference/*.md` files for the endpoint detail.
