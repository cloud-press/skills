# MCP Server (Model Context Protocol)

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

CloudPress runs a **stateless, OAuth-only, JSON-RPC 2.0** MCP server at **`POST /mcp`** (one per brand host). It exposes a curated subset of the REST API as MCP **tools** (reads broadly, plus a narrow set of safe writes). It is a *remote* HTTP server — there is no SSE stream and no session id.

### Connecting an MCP client (end-user setup)

> **NOTE — surface this to anyone setting up CloudPress in an MCP client.**
>
> Modern MCP clients connect to CloudPress directly over **remote Streamable HTTP** — no local bridge or config file. The quick-start parameters are:
>
> - **Transport:** Streamable HTTP (remote)
> - **URL:** `https://my.cloudpress.com/mcp`
> - **Headers / credentials:** none up front — auth happens *after* setup via the OAuth browser flow.
>
> There is nothing to paste into a config file and no token to pre-provision. After the server is added, the client prompts the user to sign in to CloudPress and authorize; the access token is obtained and cached automatically.
>
> **Host:** replace `my.cloudpress.com` with the user's CloudPress brand hostname. White-label brands each have their own host (e.g. `brand.example.com`) — the `/mcp` URL must match the brand you authorize against, because tokens are brand-locked (see audience binding below).
>
> **Claude (desktop) — custom connector.** **Customize → Connectors → Add custom connector**, enter a **Name** (e.g. `CloudPress`) and the **Remote MCP server URL** `https://my.cloudpress.com/mcp`, then **Add**. More detail: <https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp>. Claude then prompts to authenticate with the CloudPress account to finish.
>
> **OpenAI Codex (desktop).** **Settings → MCP Servers → Add Server**, enter the URL `https://my.cloudpress.com/mcp` (no fields beyond the URL), save. Codex then prompts to authenticate with the CloudPress account to finish.
>
> **Advanced — stdio bridge (older clients only).** A client that only speaks **stdio** and can't reach a remote HTTP endpoint can use the [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge, which runs locally over stdio and proxies to CloudPress's `/mcp`, handling the OAuth login. Add CloudPress under the client's `mcpServers` object (e.g. `claude_desktop_config.json`):
>
> ```json
> "cloudpress": {
>   "command": "npx",
>   "args": ["-y", "mcp-remote", "https://my.cloudpress.com/mcp"]
> }
> ```
>
> If `npx` is not on the client's PATH (common — GUI apps don't inherit your shell PATH) and **`mise`** is available, use it to provide `npx`:
>
> ```json
> "cloudpress": {
>   "command": "mise",
>   "args": ["x", "--", "npx", "-y", "mcp-remote", "https://my.cloudpress.com/mcp"]
> }
> ```
>
> Then **fully restart** the client; first use opens a browser to authorize.

### Transport

- `POST /mcp` → JSON-RPC. `GET`/`PUT`/`PATCH`/`DELETE /mcp` → **`405`** `{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Only POST JSON-RPC is supported at /mcp"}}`.
- Request body is a single JSON-RPC object (**batch arrays are rejected** with `-32600`). Malformed JSON → `-32700` Parse error.
- Notifications (a request with **no `id`**, e.g. `notifications/initialized`) get **`202`** with an empty body.
- **CORS** is enabled for `/mcp` (origins `*`, methods GET/POST/OPTIONS, exposes `WWW-Authenticate`/`Retry-After`) — unlike `/api`, which is not browser-accessible. A browser `Origin`, if present, must match the request host (DNS-rebinding guard) or **`403`** `Origin not allowed`; non-browser clients send no `Origin` (allowed).
- **`MCP-Protocol-Version`** header, if sent, must be one of `2025-06-18`, `2025-03-26`, `2024-11-05`, else **`400`**. Blank is allowed.
- **Rate limit:** 6000 requests / 10 min, keyed per OAuth token (10× the `/api` limit).

### Authentication — OAuth only, audience-bound

`/mcp` accepts **only OAuth access tokens** (session and API-key credentials are refused). On top of the normal OAuth checks (brand isolation, account present, **trial accounts blocked**, live role re-check), the token must be **audience-bound to this MCP resource** (RFC 8707): its `resource` must equal the `/mcp` URL of the brand host it was authorized against — **`https://my.cloudpress.com/mcp`** on the default brand.

- A token minted for `/api` (no `resource`) or for another brand's `/mcp` → **`401`**, body `{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"invalid_token: token audience is not valid for this MCP resource"}}`, header `WWW-Authenticate: Bearer resource_metadata="https://my.cloudpress.com/.well-known/oauth-protected-resource/mcp"` (the brand host you called).
- Conversely, an `/mcp`-audience token is rejected at `/api` with `401 invalid_token` (see [Authentication](../SKILL.md#authentication)).
- The audience is fixed at **authorize** time and inherited immutably across refresh.
- A token whose workspace has been deleted (archived) → **`401`** with the same JSON-RPC body and `WWW-Authenticate` challenge, message `invalid_token: workspace_archived`. Retrying cannot succeed.
- While the platform is in maintenance, non-staff callers get **`503`** with a `Retry-After` header and a plain (not JSON-RPC) body `{"errors":[…],"code":"maintenance"}`; retry later.

### Protected-resource metadata (RFC 9728)

```bash
GET /.well-known/oauth-protected-resource        # root form
GET /.well-known/oauth-protected-resource/mcp     # canonical (advertised in the 401 challenge)
```
```json
{
  "resource": "https://<host>/mcp",
  "authorization_servers": ["https://<host>"],
  "scopes_supported": ["sites:read","sites:write","domains:read","domains:write","dns:read","dns:write","mailspace:read","mailspace:write","billing:read","cpanel:read"],
  "bearer_methods_supported": ["header"]
}
```
`scopes_supported` is rendered from the server's **whole** scope vocabulary — all ten
scopes — not from the subset the MCP tools happen to use. Do not read it as a list of
what `/mcp` exposes: `mailspace:*` and `cpanel:read` are advertised here but back no
MCP tool (see "Not exposed as tools"), and `billing:write` is absent because no such
scope exists at all.

The client follows `authorization_servers` to `GET /.well-known/oauth-authorization-server` (see [OAuth 2.1](../SKILL.md#oauth-21)) to discover the authorize/token endpoints, then runs the standard PKCE flow.

### JSON-RPC methods

| Method | Result |
|---|---|
| `initialize` | `{ "protocolVersion": "2025-06-18", "capabilities": { "tools": { "listChanged": false } }, "serverInfo": { "name": "cloudpress-mcp", "version": "1" } }` (echoes a supported requested version) |
| `ping` | `{}` |
| `tools/list` | `{ "tools": [ … ] }` — **filtered to the tools the token's scopes allow** |
| `tools/call` | executes a tool (see result shape below) |
| `notifications/*` | acknowledged, no response (202) |
| anything else | `-32601` Method not found |

**JSON-RPC error codes:** `-32700` parse error, `-32600` invalid request / batch / origin / version / auth, `-32601` method not found, `-32602` invalid params (`Unknown tool`, `insufficient_scope` with `data.required_scope`, `arguments must be an object` when `arguments` is present but not a JSON object, missing `request_id`), `-32603` internal error.

### Scopes & tool visibility

Each tool declares a required scope from the same vocabulary as the REST API. `tools/list` shows only tools the token's scopes cover. Calling a tool the token lacks scope for returns a **JSON-RPC error in a `200`** (not an HTTP 403):
```json
{ "jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"insufficient_scope","data":{"required_scope":"sites:write"}} }
```

### Argument validation

Before a tool runs, its `arguments` are checked against the tool's input schema (the one `tools/list` advertises). A violation comes back as a normal result with `"isError": true` and a text block with **one line per problem** — the field and the rule broken, never the submitted value — and no idempotency key is consumed. The lines read `<field>: is required`, `<field>: unknown argument`, `<field>: does not match pattern <pattern>`, `<field>: must be one of <values>`, `<field>: must be of type <type>`, `<field>: is too short (minimum N)` / `is too long (maximum N)`, `<field>: must be at least N` / `must be at most N`. Unknown arguments are rejected, not ignored. Identifier and date arguments carry strict patterns: a Shield rate-limit rule, custom WAF rule or access-list id is digits only (`^[0-9]{1,19}$`), an edge-rule `guid` is letters, digits and hyphens (up to 64 characters), a Shield events or origin-log `date` is `MM-DD-YYYY`, and the events `continue` token is base64-alphabet characters, up to 2048. The check runs after the scope check and the `request_id` check, and before idempotency.

### Idempotency (mutation tools)

Every **write** tool requires an `arguments.request_id` (an idempotency key) — omitting it → `-32602` `"request_id is required for this tool"`. Keyed per (token, tool, `request_id`) with a fingerprint of the other arguments:
- Replay of a **completed** call → returns the original stored result (no re-execution).
- Same `request_id` still **in flight** → success result `{"structuredContent":{"status":"processing"},"isError":false,...}`.
- Same `request_id` with **different arguments** → `isError:true` "already used with different arguments. Use a new request_id."

Keys are retained ~24h (daily cleanup). Each write tool's behavior is advertised in its `tools/list` `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`).

**`idempotentHint:false` is the default, not a declaration.** A tool is reported as
non-idempotent unless it *opts in* to idempotency, so the absence of the hint carries
no meaning — what tools actually declare is `idempotent: true`. **Nine** of the 32
write tools end up non-idempotent, either by declaring `false` outright or by never
declaring anything:

| Non-idempotent write tool | How |
|---|---|
| `create_edge_rule`, `create_waf_custom_rule`, `create_rate_limit`, `create_access_list`, `activate_shield` | declare `idempotent: false` |
| `create_dns_zone`, `create_dns_record`, `restart_site`, `create_site_backup` | declare nothing — they inherit the `false` default |

Two of these are easy to miss: **`create_dns_record`, `restart_site` and `create_site_backup` are also
non-idempotent**, and `restart_site` is not a create at all. Avoid blind retries on
any of the nine; to change an existing record use the corresponding `update_*` tool
(by id/Guid). Note that the idempotency machinery above still dedupes a replay of the
*same* `request_id` on these tools — the hint describes what happens when you retry
with a **new** one.

### Tool result shape

A successful `tools/call` returns both a text block and structured data — the same payload in both:
```json
{ "content": [ { "type": "text", "text": "<JSON string>" } ], "structuredContent": { … }, "isError": false }
```

**Do not assume a tool's payload matches its REST counterpart.** Only **21 of the 75**
tools render the shared `/api` templates; the other 54 build their own Hash, and those
diverge from REST in shape. Four patterns cover the whole surface:

| Pattern | Tools | Shape |
|---|---|---|
| **REST templates** | 21 read/create tools, mostly the sites / DNS / domains / orders / subscriptions / upcoming-charges reads (`list_sites`, `get_site`, `list_dns_zones`, `get_order`, `get_upcoming_charges`, …) | byte-identical to the REST response |
| **Write acknowledgement** | most mutation tools — the deletes, `rename_site`, `restart_site`, `purge_cdn_cache`, `toggle_edge_rule`, `deactivate_shield`, `update_dns_record`, `update_rate_limit`, `update_waf_custom_rule`, `update_curated_access_list`, `create_access_list`, `create_site_backup` | `{"status": "accepted", "<identity>": "…"}` — see below |
| **Named-key wrapper** | `list_site_tasks`, `list_edge_rules`, `list_waf_custom_rules`, `list_waf_managed_rules`, `list_rate_limits`, `list_access_lists`, `list_curated_access_lists`, `search_domains` | a single-key object wrapping the array, **where the REST endpoint returns a bare array** |
| **Upstream passthrough** | the live observability reads (`get_cdn_metrics`, `get_cdn_status`, `get_cdn_caching`, `get_cache_status`, `get_cdn_logs`(`_summary`), `get_origin_logs`, `get_resource_metrics`, `get_dns_metrics`, `get_shield_status`, `get_waf_config`, `get_shield_events`, `get_shield_metrics`) | the upstream vendor/service payload, forwarded largely as-is |

Where a write tool returns that acknowledgement, it carries an **identity key alongside
`status`** — `site_id`, `guid`, `record_id`, `rule_id`, `list_id`, `dns_zone_id` or
`configuration_id`, depending on the tool. That key is what you need to address the
record you just created or changed, and for a create it is the only place the new id is
handed to you.

**Several Shield and edge write tools are shape-conditional at runtime**, so do not
hard-code either branch: `activate_shield`, `create_edge_rule`, `create_waf_custom_rule`,
`create_rate_limit`, `update_shield`, `update_bot_detection` and `update_access_list`
return the **upstream object verbatim** when the upstream supplied one, and fall back to
the `{"status": "accepted", …}` envelope when it did not. Branch on whether `status` is
present rather than assuming. Two further exceptions: `update_cdn_caching` and `update_cdn_settings` return the
**refreshed config** (no `status` key at all), and `create_dns_zone` /
`create_dns_record` render the **REST templates** like the reads.

**Business failures are not JSON-RPC errors** — they come back as a normal result with `"isError": true` and a text message. Secret redaction is applied to both emits: `get_site` includes `site.ssh` **only** if the token also holds `sites:write` **and** the user has edit permission on the site, and even then the SSH `password` is dropped for a user without edit permission; `get_order` always strips `site.ssh_data`.

### Tool catalog

**75 tools**, all account-scoped (operate on the authorized account). Reads are broad; writes cover DNS CRUD, site rename/restart, site backups (list and create), CDN caching + settings + purge, edge rules, and the full Shield surface (activate/deactivate, WAF settings & managed/custom rules, rate limits, access lists, bot detection, known bots). `*` = required argument. Mutations (✎) require `request_id`. Registrar writes, order/site/cart writes, backup restores and exports, SSO, and the account/user/API-key surface remain REST-only (see the end of this section).

**Sites** (`sites:read` / `sites:write`)
| Tool | Scope | Args | Notes |
|---|---|---|---|
| `list_sites` | `sites:read` | — | active **and pending-delete** sites — a site scheduled for deletion is still listed. Filter on the site's own state if you only want live ones |
| `get_site` | `sites:read` | `id*` | refused (`isError: true`, `Site is suspended for non-payment`) while the site is suspended for an unpaid invoice. Same scope as `list_sites` — resolves a pending-delete site too (it returns a minimal payload, powered off). SSH creds (`ssh`) only if token also has `sites:write`, and the `ssh.password` only for a user with edit permission on the site; the payload also carries `ssh_status` (`"available"`, `"unavailable"` or `"none"`) whatever the token's scopes, so a read-only token can see that credentials exist without receiving them |
| `rename_site` ✎ | `sites:write` | `id*`, `name*`, `request_id*` | name-only (no plan change); returns `{status:"accepted"}`. Refused (`Site is suspended for non-payment`) while the site is suspended for an unpaid invoice |
| `restart_site` ✎ | `sites:write` | `id*`, `request_id*` | async container restart. Refused (`isError: true`) while the site's server is offline. While the server is under maintenance the restart is still accepted and held until it ends: the acknowledgement then also carries `"deferred": true`, a `message` and a `node_status` object alongside `status` and `site_id` |
| `list_site_tasks` | `sites:read` | `id*`, `page`, `per_page` | a site's task/activity history, newest first. **Full history, paginated** (50/page, max 100) — unlike `GET /api/sites/:id/tasks`, which returns at most the 100 most recent in one bare array, so counts and totals differ between the two. **The shape differs too**: this tool returns `{"tasks": [ … ]}`, an object wrapping the array, where the REST endpoint returns the bare array — so the tasks are one level deeper than a REST-shaped parser expects. Same `labels` redaction and `performed_by` masking as REST |
| `list_site_backups` | `sites:read` | `id*` | the site's backups read live, grouped by volume: `{"volumes": {"<volume label>": {"id", "size", "usage", "archives": [{"id", "name", "created"}]}}}`. A volume's `id` is the `volume_id` that `create_site_backup` takes. Differs from `GET /api/sites/:id/backups`: the volumes are wrapped under `volumes`, a volume with no archives still carries `id`/`size`/`usage` with `archives: []` (REST returns `{}` for it), and a failed read is an `isError: true` result (`Could not read the site's backups. Try again later.`) rather than an empty list |
| `create_site_backup` ✎ | `sites:write` | `id*`, `volume_id*` (integer), `name*` (1–100 chars, no `<` or `>`), `request_id*` | async backup of one volume; returns `{"status":"accepted","site_id","volume_id","name"}` — follow progress with `list_site_tasks`. **Non-idempotent** (a new `request_id` takes another backup). Needs edit rights on the site (`Not authorized` otherwise); an unknown volume is `Volume not found`; a backup already queued or running for the site, or the site's daily backup cap, is an `isError: true` result carrying the same message as the REST `backup_in_progress` / `rate_limited` refusal; and the same node-offline/maintenance refusal as the REST route comes back as an `isError: true` result |

**DNS** (`dns:read` / `dns:write`)
| Tool | Scope | Args |
|---|---|---|
| `list_dns_zones` | `dns:read` | `page`, `per_page` |
| `get_dns_zone` | `dns:read` | `id*` |
| `create_dns_zone` ✎ | `dns:write` | `name*`, `request_id*` |
| `delete_dns_zone` ✎ | `dns:write` | `id*`, `request_id*` — needs destroy access on the zone's workspace (`Not authorized` otherwise) |
| `get_dns_metrics` | `dns:read` | `id*`, `date_from`, `date_to` |
| `list_dns_records` | `dns:read` | `dns_zone_id*`, `page`, `per_page` |
| `get_dns_record` | `dns:read` | `dns_zone_id*`, `id*` |
| `create_dns_record` ✎ | `dns:write` | `dns_zone_id*`, `record_type*` (int code: `0`=A, `1`=AAAA, `2`=CNAME, `3`=TXT, `4`=MX, `6`=Flatten, `8`=SRV, `9`=CAA, `12`=NS, `13`=SVCB, `14`=HTTPS, `15`=TLSA; Redirect, PullZone, PTR and Script are refused), `value*`, `request_id*`, + `ttl/name/priority/weight/port/flags/record_tag/comment`. `value` for SVCB/HTTPS is `priority target params` (e.g. `1 . alpn="h3,h2"`); for TLSA it is `usage selector matching-type certificate-data` (e.g. `3 1 1 <hex>`) |
| `update_dns_record` ✎ | `dns:write` | `dns_zone_id*`, `id*`, `request_id*`, + `ttl/value/priority/weight/port/flags/record_tag/comment` (`value` takes the same SVCB/HTTPS/TLSA forms as `create_dns_record`) |
| `delete_dns_record` ✎ | `dns:write` | `dns_zone_id*`, `id*`, `request_id*` |

`create_dns_zone` needs edit access on the workspace (`Not Authorized` otherwise), `delete_dns_zone` needs destroy access on it (`Not authorized`), and the three DNS record tools need edit access on the zone (`Not authorized`), and `update_dns_record` / `delete_dns_record` refuse a record that a domain redirect manages (`This record is managed by a redirect. Change or remove it on the Redirects page.`).

Every tool that takes a site `id` (everything on a single site, including `restart_site` and the CDN, Shield, edge rule, backup and task tools) is refused with `Site is suspended for non-payment` while the site is suspended for an unpaid invoice; `list_sites` is not.

**Domains & registration** (`domains:read`)
| Tool | Args | Notes |
|---|---|---|
| `list_domains` | `page`, `per_page` | site hostnames |
| `get_domain` | `id*` | |
| `list_domain_registrations` | `q` | registrar registrations. Without billing-view rights on the workspace the `fees` key is omitted from each registration |
| `get_domain_registration` | `id*` | same `fees` omission without billing-view rights |
| `list_domain_contacts` | `q` | |
| `get_domain_contact` | `id*` | **integer** ID, not a GUID |
| `check_domain_availability` | `domain*` | availability + pricing |
| `search_domains` | `base_name*` | multi-TLD search. Each result carries `status`: `available`, `taken` or `unknown` (the registry could not be asked) — treat `unknown` as neither available nor taken. `transfer_price_cents` is `null` when the TLD cannot be transferred in, and `0` when the transfer is free |
| `suggest_domains` | `domain*` | registrar suggestions |

All registrar **writes** (register/transfer, contact CRUD, hosts) are intentionally **not** exposed — use the REST API for those.

**CDN / Cache / Logs / Metrics** (site-scoped). Reads `sites:read`; writes `sites:write`. CDN reads/writes need a provisioned pull zone (else `cdn_not_active`).
| Tool | Scope | Args | Notes |
|---|---|---|---|
| `get_cdn_status` | `sites:read` | `id*` | pull-zone status overview |
| `get_cdn_caching` | `sites:read` | `id*` | caching settings (smart cache, expirations, vary toggles, stale-while-*) |
| `get_cdn_settings` | `sites:read` | `id*` | the same payload as `GET /api/sites/:id/cdn/settings` (see [CDN settings](endpoints-cdn.md#cdn-settings)): blocked countries, regions served, error-page settings and, on packages that include the Optimizer, its tuning. `cdn_not_active` / `cdn_settings_unavailable` as `isError: true` results |
| `get_cache_status` | `sites:read` | `id*` | cache-layer status (redis/nginx/bunny). Refused (`isError: true`) while the site's server is not online |
| `get_cdn_metrics` | `sites:read` | `id*`, `period`/`period_start`, `step` | read despite REST POST. **Given neither `period` nor `period_start` it defaults to the 24h preset**, where the REST endpoint `422`s — a deliberate divergence, so a bare call returns data instead of an error. Pass a window explicitly if you need a specific one |
| `get_cdn_logs` | `sites:read` | `id*`, + CDN log filters (`from/to/period/status/cache_status/country/url_contains/limit/offset/order`) | window ≤ 3 days |
| `get_cdn_logs_summary` | `sites:read` | same filters | aggregated |
| `get_origin_logs` | `sites:read` | `id*`, `date` (MM-DD-YYYY) | |
| `get_resource_metrics` | `sites:read` | `id*`, `kind[]`, `period_start`, `period_end`, `step` | no range → snapshot; range → series |
| `update_cdn_caching` ✎ | `sites:write` | `id*`, `request_id*`, + any caching fields | **merge** — sends only the keys you pass; returns the refreshed config |
| `update_cdn_settings` ✎ | `sites:write` | `id*`, `request_id*`, + any of `blocked_countries` (ISO codes; `[]` clears), `geo_zones` (`eu`/`us`/`asia`/`sa`/`af` booleans; at least one stays on), `error_page_whitelabel` (on needs a premium package), `error_page_custom_enabled`, `error_page_custom_code` (HTML, up to 64 KB measured in bytes; scripts, handlers and embeds stripped), and the `optimizer_*` image, width, WebP, minify and prerender fields as on the REST route | **merge** — sends only the keys you pass and returns the refreshed settings; idempotent, not destructive. At least one field is required (`No CDN settings fields provided to update`). Failures are `isError: true` results naming the REST code (`invalid_input`, `optimizer_not_in_plan`, `error_page_whitelabel_not_in_plan`, `cdn_not_active`). Needs edit rights on the site |
| `purge_cdn_cache` ✎ | `sites:write` | `id*`, `request_id*` | purges the entire pull-zone cache |

**Edge rules** (`sites:read` / `sites:write`, site-scoped, CDN active). System (`CPRESS -`) rules are hidden and cannot be created, relabeled into, updated, deleted, or toggled. The six action types the platform does not offer — `15`, `17`, `21`, `22`, `33`, `34` — are refused with `action_not_offered` as in REST (see [Sites / Edge Rules](endpoints-cdn.md#sites--edge-rules)); `guid` must match `^[A-Za-z0-9-]{1,64}$`.
| Tool | Scope | Args | Notes |
|---|---|---|---|
| `list_edge_rules` | `sites:read` | `id*` | returns each rule's Bunny `Guid` + readable labels |
| `create_edge_rule` ✎ | `sites:write` | `id*`, `request_id*`, `ActionType*`, + `ActionParameter1/2/3`, `TriggerMatchingType`, `Triggers`, `ExtraActions`, `Description`, `Enabled`, `OrderIndex` | **non-idempotent** (creates a fresh rule). Bunny PascalCase shape |
| `update_edge_rule` ✎ | `sites:write` | `id*`, `guid*`, `request_id*`, + any of the create fields | **merge** (read-modify-write; send only what changes) — an MCP-only convenience; the REST/web update is a full replace |
| `delete_edge_rule` ✎ | `sites:write` + destroy role | `id*`, `guid*`, `request_id*` | |
| `toggle_edge_rule` ✎ | `sites:write` | `id*`, `guid*`, `enabled*`, `request_id*` | enable/disable |

**Shield** (site-scoped). Reads `sites:read`; writes `sites:write`. Most tools here are plan-gated (`shield_not_in_plan`) — the gate is per-tool, so check the row rather than assuming it applies uniformly. Reads/writes need a provisioned shield zone (`shield_not_active`).
| Tool | Scope | Args | Notes |
|---|---|---|---|
| `get_shield_status` | `sites:read` | `id*` | config summary (no engine-config) |
| `get_waf_config` | `sites:read` | `id*` | full WAF config incl. engine-config (paranoia levels + protocol allow-lists) |
| `list_waf_managed_rules` | `sites:read` | `id*` | managed-rule catalogue (rule ids for `update_shield`) |
| `list_waf_custom_rules` | `sites:read` | `id*` | custom rules + their ids |
| `list_rate_limits` | `sites:read` | `id*` | rate-limit rules + their ids |
| `list_access_lists` | `sites:read` | `id*` | custom allow/block lists + their ids |
| `list_curated_access_lists` | `sites:read` | `id*` | curated Bunny threat lists (no REST equivalent) |
| `get_shield_events` | `sites:read` | `id*`, `date`, `continue` | event log |
| `get_shield_metrics` | `sites:read` | `id*`, `view` (`individual`/`overview`) | Shield stats series |
| `activate_shield` ✎ | `sites:write` | `id*`, `request_id*` | **non-idempotent**; **`shield_not_active`** if there is no pull zone (not `cdn_not_active` — the Shield path never emits that literal) |
| `deactivate_shield` ✎ | `sites:write` + destroy role | `id*`, `request_id*` | soft (disables WAF + DDoS) |
| `update_shield` ✎ | `sites:write` | `id*`, `request_id*`, + WAF / sensitivity (paranoia) / protocol / DDoS / `learning_mode` / `whitelabel_response_pages` fields | **merge** (all fields optional). There is no plan field — the Shield plan follows the site's package. Turning `whitelabel_response_pages` or `waf_realtime_threat_intelligence_enabled` **on** needs a premium package (silently dropped otherwise); off is always allowed |
| `update_bot_detection` ✎ | `sites:write` | `id*`, `request_id*`, + `execution_mode` / sensitivity / fingerprint fields | **premium-only** (`shield_not_premium`); merge |
| `create_waf_custom_rule` ✎ | `sites:write` | `id*`, `request_id*`, `rule_name*`, `action_type*`, `variable_type*`, `operator_type*`, `severity_type*`, `value*`, + `variable_subselector`, `rule_description` | **premium-only**, **non-idempotent**. `rule_name`/`rule_description`: letters, numbers, spaces only |
| `update_waf_custom_rule` ✎ | `sites:write` | `id*`, `rule_id*`, `request_id*`, `rule_name*`, `action_type*`, `variable_type*`, `operator_type*`, `severity_type*`, `value*`, + `variable_subselector`, `rule_description` | **full replace** — the schema **requires** the whole rule field set, not just the ids. Sending only `id`/`rule_id`/`request_id` is rejected by schema validation before the call runs; read the current rule with `list_waf_custom_rules` and resubmit every field. Not premium-gated. `rule_name`/`rule_description`: letters, numbers, spaces only; omitting `rule_description` clears the stored description |
| `delete_waf_custom_rule` ✎ | `sites:write` + destroy role | `id*`, `rule_id*`, `request_id*` | not premium-gated |
| `create_rate_limit` ✎ | `sites:write` | `id*`, `request_id*`, `rule_name*`, `action_type*`, `match_variable*`, `operator_type*`, `severity_type*`, `value*`, `request_count*`, `timeframe*`, + `block_time`, `counter_key_type`, `rule_description` | **non-idempotent**. `rule_name`/`rule_description`: letters, numbers, spaces only |
| `update_rate_limit` ✎ | `sites:write` | `id*`, `rule_id*`, `request_id*`, `rule_name*`, `action_type*`, `match_variable*`, `operator_type*`, `severity_type*`, `value*`, `request_count*`, `timeframe*`, + `block_time`, `counter_key_type`, `rule_description` | **full replace** — the schema **requires** the whole rule field set, not just the ids. A partial call is rejected by schema validation before it runs; read the current rule with `list_rate_limits` and resubmit every field. Omitting `rule_description` clears the stored description |
| `delete_rate_limit` ✎ | `sites:write` + destroy role | `id*`, `rule_id*`, `request_id*` | |
| `create_access_list` ✎ | `sites:write` | `id*`, `request_id*`, `name*`, `type*`, `content*`, + `description`, `checksum`, `action` (`allow`/`block`) | **non-idempotent**; also sets the list action (warn-and-continue). **Partial success is reported, not raised**: the list is created and the response still says `"status": "accepted"`, but carries `"action_set": false` plus a `configure_warning` string when the action could not be applied. Check `action_set` whenever you pass `action` — otherwise a list silently exists with the wrong action |
| `update_access_list` ✎ | `sites:write` | `id*`, `list_id*`, `request_id*`, + `name`, `content`, `checksum`, `action` | content full-replace |
| `delete_access_list` ✎ | `sites:write` + destroy role | `id*`, `list_id*`, `request_id*` | |
| `get_known_bots` | `sites:read` | `id*` | known-bot categories and bots, same `{"categories": [...]}` payload as `GET .../shield/known_bots` (see [Shield](endpoints-shield.md#known-bots)); plan-gated, not premium-gated |
| `update_known_bot` ✎ | `sites:write` | `id*`, `bot_id*`, `action*` (0 follow category, 1 block, 2 allow, 3 ignore), `request_id*` | idempotent, not premium-gated. Returns `{"category": {...}}` (the bot's category, re-read), or the upstream object / `{"status":"accepted"}` if the re-read is unavailable. `bot_id` and `action` must be JSON integers (`invalid_input: … must be an integer` otherwise) |
| `update_known_bot_category` ✎ | `sites:write` | `id*`, `category*`, `action*` (0 none, 1 block, 2 allow), `request_id*` | `destructiveHint: true`, idempotent, not premium-gated. Bunny **irreversibly clears every bot setting in the category that equals the new action**; only `reset_known_bots` restores defaults. Same result shape as `update_known_bot`; integer-only args |
| `reset_known_bots` ✎ | `sites:write` | `id*`, `request_id*`, and **exactly one** of `category` or `bot_id` | `destructiveHint: true`, idempotent, not premium-gated. Restores Bunny's defaults for a whole category (several sequential upstream calls; a mid-way failure is `isError: true` with `Reset N of M bots: …`) or one bot. Giving both or neither → `invalid_input: give exactly one of category or bot_id` |
| `update_curated_access_list` ✎ | `sites:write` | `id*`, `configuration_id*`, `request_id*`, + `is_enabled`, `action` (int) | curated list enable/action (no REST equivalent; sellable plans only) |

**Orders / Subscriptions / Upcoming charges** (`billing:read`, read-only). `list_orders`, `get_order`, `list_subscriptions` and `get_subscription` additionally require billing-view rights on the token's workspace: a user without them gets an `isError: true` result `Not authorized to view this workspace's billing`, whatever scopes the token holds.
| Tool | Args |
|---|---|
| `get_upcoming_charges` | — (what will be added to the workspace's next invoice; same payload as `GET /api/billing/upcoming_charges`. A business error `Not authorized to view this workspace's upcoming charges` is returned to a user without the right billing access) |
| `list_orders` | `page`, `per_page` |
| `get_order` | `id*` (always strips SSH) |
| `list_subscriptions` | `page`, `per_page` |
| `get_subscription` | `id*` |

**Not exposed as tools** (use the REST API, with a session/API-key credential where OAuth-blocked): site create/delete/resize, backup restores and exports (listing and creating a backup are tools), SSO, users/roles/accounts/API-keys, carts & order/domain-order writes, registrar/contact/host writes, site-domain & certificate writes, the global `/api/tasks` endpoints (only the per-site task history is a tool — see `list_site_tasks`), the whole cPanel-hosting and Mailspace surface, and all billing **writes** (there is no `billing:write` scope).

Also REST-only, and easy to assume otherwise because a neighbouring read *is* a tool:

- **Site cache writes** — updating, clearing and purging the site's own cache layers. `get_cache_status` reads them, but nothing writes them; `purge_cdn_cache` is the CDN pull-zone purge, a different thing on a different layer.
- **Site variants** — listing and changing a site's variant (PHP version and the like). Neither the read nor the write is a tool.
- **Domain-registration processes** — listing, showing, resending and cancelling registrar processes, even though the rest of the domain read surface is exposed.
- **`GET /api/about`** — the token/workspace introspection endpoint.
