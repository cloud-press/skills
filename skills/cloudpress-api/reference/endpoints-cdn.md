# CDN, Cache, Edge Rules & Logs

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites / CDN

`GET /api/sites/:site_id/cdn` — Bunny pull-zone status/config. Scope `sites:read`. `409 cdn_not_active` if there is no pull zone **or** the zone exists but its configuration could not be loaded (upstream failure) — a `409` here does **not** prove the CDN is off.

```json
{
  "active": true, "cdn_type": "premium", "optimizer_enabled": true,
  "origin_url": "https://origin.example.com", "origin_type": 0,
  "enable_logging": true, "origin_shield_enabled": false, "auto_ssl": true,
  "cache_control_max_age_override": 3600, "smart_cache": true, "cache_enabled": true,
  "hostnames": [ { "value": "www.example.com", "force_ssl": true, "has_certificate": true, "is_system_hostname": false } ]
}
```

`"active"` is a hardcoded `true` in this payload, never `false` — reaching a `200` at all is what tells you the zone loaded. Don't branch on it; branch on the `409` instead.

#### Caching settings

**Base route:** `/api/sites/:site_id/cdn/caching` — the pull-zone caching configuration (smart cache, expirations, vary toggles, stale-while-*). **Distinct from** the async `/api/sites/:site_id/cache` layer management (redis/nginx/bunny) below. All require **CDN active** (`409 cdn_not_active`). Sync; upstream failures → `502`.

- `GET .../cdn/caching` — settings. Scope `sites:read`.
  ```json
  { "smart_cache": true, "cache_expiration": 3600, "browser_cache_expiration": 0,
    "query_string_ordering": true, "cache_error_responses": false,
    "vary_avif": false, "vary_webp": true, "vary_mobile": false, "vary_hostname": false,
    "vary_country_code": false, "vary_country_state_code": false, "vary_cookie": false,
    "cookie_vary_parameters": [], "query_string_vary_parameters": [],
    "disable_cookies": false, "cache_slice": false,
    "stale_while_offline": true, "stale_while_updating": true }
  ```
- `PATCH .../cdn/caching` — update. Scope `sites:write` (+ edit permission). **Partial** — only the keys you send are written (the update is forwarded upstream as a sparse write; unsent keys keep their current value, and a key sent as `null` counts as unsent). A body with no recognized keys writes nothing and still returns `200` with the current settings. Returns the refreshed settings (same shape as GET). Permitted fields: the scalar/boolean keys above plus the two arrays `cookie_vary_parameters[]` and `query_string_vary_parameters[]`. `cache_expiration` is seconds (`-1` = respect origin, `0` = cache nothing).
- `POST .../cdn/caching/purge` — purge the entire pull-zone cache. Scope `sites:write` (+ edit permission). Sync; **`200`** with an empty body.

#### CDN settings

**Base route:** `/api/sites/:site_id/cdn/settings` — blocked countries, delivery regions, error pages and (on packages that include it) the Optimizer. **Distinct from** `cdn/caching` above. Both routes require **CDN active** (`409` `{"error":"cdn_not_active","code":"cdn_not_active"}`).

- `GET .../cdn/settings` — scope `sites:read`.
  ```json
  { "blocked_countries": ["NL"],
    "geo_zones": { "eu": true, "us": true, "asia": true, "sa": true, "af": true },
    "error_page_whitelabel": false, "error_page_custom_enabled": false, "error_page_custom_code": "",
    "optimizer_in_plan": true, "error_page_whitelabel_in_plan": false,
    "optimizer_image_quality": 85, "optimizer_mobile_image_quality": 70,
    "optimizer_desktop_max_width": 0, "optimizer_mobile_max_width": 0,
    "optimizer_webp": true, "optimizer_minify_css": false, "optimizer_minify_js": false,
    "optimizer_prerender_html": false }
  ```
  The `optimizer_*` image, width, `webp` and minify keys are present only when `optimizer_in_plan` is `true`; `optimizer_prerender_html` is also reported on a package without the Optimizer when it is on. The payload can carry further keys beyond those listed — ignore keys you do not recognize. `503` `{"error":"cdn_settings_unavailable","code":"cdn_settings_unavailable"}` when the zone's settings cannot be read.
- `PATCH .../cdn/settings` — scope `sites:write` (+ edit permission). **Partial** — only the keys you send are written; a body with no recognized keys writes nothing. Returns **`200`** with the refreshed settings (same shape as GET). A key sent as `null` counts as unsent, except the `optimizer_*` keys, where `null` is refused with **422** `invalid_input` (`invalid_optimizer_setting` followed by the key name).

| Param | Type | Notes |
|-------|------|-------|
| `blocked_countries` | Array of String | ISO 3166-1 alpha-2 codes, case-insensitive (stored upper-case); `[]` clears the list |
| `geo_zones` | Object | Booleans keyed `eu`, `us`, `asia`, `sa`, `af`; at least one region must remain on (`no_region_enabled`) |
| `error_page_whitelabel` | Boolean | Turning it **on** (unbranded error pages) needs a premium package — else `422` `error_page_whitelabel_not_in_plan`; off is always allowed |
| `error_page_custom_enabled` | Boolean | Enabling it with no saved custom page is refused (`invalid_error_page: blank`) |
| `error_page_custom_code` | String | HTML, at most 64 KB; scripts, event handlers and embeds are stripped before saving |
| `optimizer_image_quality`, `optimizer_mobile_image_quality` | Integer | `1`–`100` |
| `optimizer_desktop_max_width`, `optimizer_mobile_max_width` | Integer | `0`–`5000` (`0` = no limit) |
| `optimizer_webp`, `optimizer_minify_css`, `optimizer_minify_js`, `optimizer_prerender_html` | Boolean | |

The `optimizer_*` keys exist only on packages that include the Optimizer; sending any (other than turning `optimizer_prerender_html` off) on another package is refused with `422` `optimizer_not_in_plan` and nothing is written. Errors, all `{"error":"<detail>","code":"<code>"}`: `422` **`invalid_input`** (the detail names the field — a bad type or range, an unknown country code, `invalid_geo_zones`, `no_region_enabled`, `invalid_error_page: …`), `422` `optimizer_not_in_plan`, `422` `error_page_whitelabel_not_in_plan`; `409` `cdn_not_active`; `502` upstream failure, and also when a write could not be confirmed on read-back.

---

### Sites / Cache

**Base route:** `/api/sites/:site_id/cache`. The `:type` segment is the cache layer: `redis`, `nginx`, `bunny`, or `all`. The `:type` filter on `PATCH`/`DELETE`/purge returns **two different 422s**:

- unknown type → `{"error":"unknown_cache_type","allowed":["redis","nginx","bunny","all"]}`
- a **valid** type whose layer the site's plan doesn't include → `{"error":"cache_type_unavailable","cache_type":"redis"}` (e.g. a plan tier with no Redis)

Branch on `error`, not on the status: both are `422`.

- `GET .../cache` — status. Scope `sites:read`. → `{ "bunny": true, "nginx": true, "redis": false }`
- `PATCH .../cache/:type` — enable layer. Scope `sites:write` (+ edit permission). **Async `202`.**
- `DELETE .../cache/:type` — disable layer. Scope `sites:write` + **edit** permission — not the destroy role, so a collaborator who can edit but not delete the site can disable a layer. **Async `202`.**
- `DELETE .../cache/:type/purge` — purge layer. Scope `sites:write` (+ edit permission). **Async `202`.**

Async responses: `{ "task_id": 12345, "status": "PENDING", "cache_type": "nginx" }` (`cache_type` echoes the `:type` you sent). Poll the task.

**Node status `409`.** While the site's server is under maintenance or offline, `GET .../cache` and every `redis`, `nginx` or `all` write answer `409` `{"errors":[…],"code":"node_maintenance"|"node_offline","node_status":{…}}`. A `bunny`-only write is still accepted (the `GET` is refused regardless). The `422` type checks run first. See [Node status](endpoints-sites.md#node-status).

---

### Sites / Edge Rules

**Base route:** `/api/sites/:site_id/edge_rules` — scopes `sites:read` / `sites:write`. All actions require **CDN active** (`409 cdn_not_active`). `:id` is the rule **Guid**. Sync; responses pass through Bunny.

- `GET .../edge_rules` — list
- `POST .../edge_rules` — create. **`201`**. Body wrapped in `edge_rule`:

| Param | Type | Notes |
|-------|------|-------|
| `Guid` | String | Omit to create |
| `ActionType` | Integer | 0–34 (e.g. 0=ForceSSL, 1=Redirect, 2=OriginUrl, 4=BlockRequest, 5=SetResponseHeader, 23=DisableWAF, 28=DisableShield), **except** six types that are not offered: `15` BypassPermaCache, `17` OriginStorage, `21` RunEdgeScript, `22` OriginMagicContainers, `33` EnableRequestCoalescing, `34` DisableRequestCoalescing. A request using one (as `ActionType` or in `ExtraActions`) is refused with `422` `action_not_offered`; the one exception is updating an existing rule that already uses that same type |
| `ActionParameter1/2/3` | String | |
| `TriggerMatchingType` | Integer | How the rule's `Triggers` combine: `0`=MatchAny, `1`=MatchAll, `2`=MatchNone |
| `Description` | String | May not start with `CPRESS -` (reserved; `422` `reserved_description`) |
| `Enabled` | Boolean | |
| `OrderIndex` | Integer | |
| `Triggers` | Array<Object> | Each: `{ Type (0=Url,1=RequestHeader,2=ResponseHeader,3=UrlExtension,4=CountryCode,5=RemoteIP,6=UrlQueryString,7=RandomChance,8=StatusCode,9=RequestMethod,10=CookieValue,11=CountryStateCode,12=OriginRetryAttemptCount,13=OriginConnectionError), PatternMatchingType (0=MatchAny,1=MatchAll,2=MatchNone), Parameter1, PatternMatches:[String] }`. The **`Triggers` array holds at most 5 conditions per rule**, and **`PatternMatches` holds up to 5 values** per condition (both Bunny maxima; the per-rule condition cap is validated first). A trigger's `PatternMatchingType` sets how its values combine. |
| `ExtraActions` | Array<Object> | `{ ActionType, ActionParameter1/2/3 }` — additional actions applied with the primary action |

- `PATCH .../edge_rules/:id` — update (Guid from URL). **`200`**. **Full replace**: omitted fields are cleared (send the complete rule). The MCP `update_edge_rule` tool differs — it merges.

Each rule in the `GET` list carries two read-only additions: `ActionTypeLabel` on the rule and `TypeLabel` on each trigger. They are not accepted on write.
- `DELETE .../edge_rules/:id` — delete. Scope `sites:write` + destroy role. **`204`**.
- `PATCH .../edge_rules/:id/enabled` — toggle. Body `{ "enabled": false }`. **`200`**.

System-managed rules (Description prefixed `CPRESS -`) are **filtered out of the `GET` list**, and they cannot be changed through the API either: a `PATCH`, `PATCH .../enabled` or `DELETE` whose Guid is a system rule, or is not a rule on this site's zone at all, answers **`404`** `{"error":"edge rule not found","code":"not_found"}`.

Edge-rule write errors (all through the same responder as the rest of CDN): **`422`** `{"error":"<detail>","code":"invalid_input"}` where the detail is `action_not_offered`, `reserved_description`, `invalid_edge_rule` (`Triggers` or `ExtraActions` not an array of objects, or an `ActionType` that is not an integer) or `invalid_edge_rule_id` (an id that is not letters, digits and hyphens, up to 64 characters). `Triggers` and `ExtraActions` entries are cut down to their documented keys, so read-only fields such as `ActionTypeLabel` and `TypeLabel` are discarded if you echo a rule back. If the zone cannot be read to check the Guid, the write is refused with `502` (`edge_rule_lookup_failed`).

---

### Sites / Logs

**Base route:** `/api/sites/:site_id/logs` — scope `sites:read`. Require **CDN active** (`409 cdn_not_active`).

- `GET .../logs/cdn` — CDN access logs. Query: `from`, `to` (ISO 8601; default the last 24 hours); or `period` (`1h`,`6h`,`24h`,`72h`; ignored when either `from` or `to` is given; `72h` looks back 71 hours to stay inside the 3-day retention); filters `status`, `cache_status`, `country`, `url_contains`; `limit` (**default 100**, clamped to 1–1000), `offset`, `order` (`asc`/`desc`). Errors: `422 invalid_period`, `422 invalid_range` (also returned when `from`/`to` can't be parsed), `422 range_exceeds_3_days`, `502 log_fetch_failed` (or another upstream message).
- `GET .../logs/cdn/summary` — aggregated summary (same query params). **Two divergences from the index route, both easy to trip over:** `limit` defaults to **1000**, not 100; and `invalid_range` / `range_exceeds_3_days` come back as **`502`** here, where the index route returns them as `422`. Only `invalid_period` is still a `422`. Upstream failure is `502 log_fetch_failed`.

  The summary body is `total`, `cache_hit_ratio`, `errors_4xx`, `errors_5xx`, `status_distribution`, `cache_status_distribution`, `top_urls`, `top_countries`, `top_ips`, `sample_size`, `stats_available`. `total`, `cache_hit_ratio`, `errors_4xx` and `errors_5xx` are window aggregates from the statistics service, and `stats_available: false` means they fell back to the sample. The distributions and `top_*` lists (up to 10 `[value, count]` pairs each) are computed from a sample of up to `limit` log lines, and the `status`/`cache_status`/`country`/`url_contains` filters narrow only that sample. **`cache_hit_ratio` is a `0.0`–`1.0` ratio**, unlike `CacheHitRate` from the metrics endpoint below, which is `0`–`100`.
- `GET .../logs/origin` — origin server logs. Query: `date`, which must be **`MM-DD-YYYY`** (e.g. `10-21-2025`; defaults to today in UTC). The format is **not validated** — any other shape builds a URL the upstream doesn't recognize and silently returns `502 origin_log_fetch_failed`, which is also what a genuine upstream failure returns. The body is `{ "logs": [ … ] }`. Each entry's `log` field is a JSON string, parsed into an added `parsed_log` key (left unparsed if it isn't valid JSON).

---

### Sites / Metrics / CDN

`POST /api/sites/:site_id/metrics/cdn` — CDN traffic/performance metrics. Scope `sites:read`, **plus site edit permission**.

This is a read operation behind a `POST` (the body carries the query), and the scope is correctly `sites:read` — but because it is routed as a `POST`, it also passes the same site-level **edit-permission** check every other write on a site passes, and that check is not waived here. A read-only collaborator holding `sites:read` gets **`403`** `{"errors":["Not Authorized"]}`. Read scope alone is not enough to call this endpoint.

```json
{ "period_start": 1704067200, "step": "hourly" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `period_start` | Integer | Yes* | Unix timestamp (>3 months old → 422) |
| `step` | String | No | Only `hourly` is special-cased (hourly buckets); any other value (incl. `monthly`) is treated as non-hourly |
| `period` | String | No | Preset `12h`/`24h`/`7d`/`30d`; `period_start` takes precedence |

\* Either `period_start` or a valid `period`. Errors use the `{"errors":[...]}` array shape (not a `"code"`): `409` `{"errors":["CDN Not active"]}` when CDN not active; `422` `{"errors":["Invalid period_start"]}`/`{"errors":["Invalid period"]}` for bad/missing period; `502` `{"errors":["Error loading metrics"]}` upstream.

**Response fields** include the scalars `TotalBandwidthUsed`, `TotalOriginTraffic`, `TotalRequestsServed` and **`CacheHitRate`** — a percentage on a 0–100 scale (so `93` means 93%, not 0.93), passed through from upstream unrounded.

> The key is **`CacheHitRate`**. There is no `CacheHitRatio` field; code branching on that name silently reads `nil`.

Timestamp-keyed chart objects (`{ "2025-11-20T00:00:00Z": 0, … }`): `OriginResponseTimeChart`, `BandwidthUsedChart`, `BandwidthCachedChart`, `CacheHitRateChart`, `RequestsServedChart`, `PullRequestsPulledChart`, `OriginTrafficChart`, `Error3xxChart`, `Error4xxChart`, `Error5xxChart`. Plus `GeoTrafficDistribution`, keyed by datacenter location (`{ "EU: Stockholm, SE": 2313 }`).

Bandwidth and traffic figures are in **bytes**, exactly as returned upstream.

> **This endpoint renders the upstream statistics payload verbatim** (only
> `UserBalanceHistoryChart` is stripped), so it carries **fields beyond those listed**
> — the request also enables origin-response-time and origin-shield-bandwidth series.
> The names above are the ones this platform reads itself and the only ones it can
> guarantee; read any others from a live response.
>
> Do not port figures from the control panel: the panel converts bandwidth to KB
> (flooring sub-1000-byte buckets to `0`), rounds and clamps `CacheHitRate`, and adds a
> reshaped `Geo` array. **None of that applies here** — those transforms live in a
> separate code path that this endpoint does not call.
