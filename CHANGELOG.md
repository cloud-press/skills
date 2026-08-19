# Changelog

All notable changes to the CloudPress agent skills are documented in this file.

Versions are `YYYY.M.PATCH` — the year and month a release was published, plus a
counter for further releases within that month. A version does **not** encode
which CloudPress platform release its API reference describes; that is recorded
separately, near the top of `skills/cloudpress-api/SKILL.md`, and is called out
in each entry below.

## [2026.8.1] - 2026-08-18

Adds two product surfaces to the reference — **cPanel hosting** and **Mailspace**
mail hosting — and corrects endpoint behavior that changed since the last release.

**API reference verified against CloudPress platform release 2026.08.01.**

> This release documents platform release 2026.08.01, which is **not yet live**.
> The cPanel and Mailspace endpoints, the three new OAuth scopes, and the
> `missing_account` and `domain_availability_unknown` error codes all ship with
> it. Everything else below is already in production.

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
- **Backup exports** (`reference/endpoints-sites.md`). Request an archive export
  and poll for the short-lived presigned download URL, including why both the
  request *and* the status read are gated as `sites:write`.
- **Three OAuth scopes:** `mailspace:read`, `mailspace:write`, and `cpanel:read`.
  Documented alongside the fact that there is deliberately no `cpanel:write` —
  every cPanel write is OAuth-blocked and needs a session or API-key credential.
  Note this does **not** generalise to billing: `mailspace:write` and
  `sites:write` each reach an endpoint that builds a cart and charges the account
  off-session, so an OAuth token holding either can spend money.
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
