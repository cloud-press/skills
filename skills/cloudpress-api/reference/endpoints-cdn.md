# CDN, Cache, Edge Rules & Logs

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites / CDN

`GET /api/sites/:site_id/cdn` — Bunny pull-zone status/config. Scope `sites:read`. `409 cdn_not_active` if no pull zone.

```json
{
  "active": true, "cdn_type": "premium", "optimizer_enabled": true,
  "origin_url": "https://origin.example.com", "origin_type": 0,
  "enable_logging": true, "origin_shield_enabled": false, "auto_ssl": true,
  "cache_control_max_age_override": 3600, "smart_cache": true, "cache_enabled": true,
  "hostnames": [ { "value": "www.example.com", "force_ssl": true, "has_certificate": true, "is_system_hostname": false } ]
}
```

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
- `PATCH .../cdn/caching` — update. Scope `sites:write`. **Partial** — only the keys you send are written (the update is forwarded upstream as a sparse write; unsent keys keep their current value). Returns the refreshed settings (same shape as GET). Permitted fields: the scalar/boolean keys above plus the two arrays `cookie_vary_parameters[]` and `query_string_vary_parameters[]`. `cache_expiration` is seconds (`-1` = respect origin, `0` = cache nothing).
- `POST .../cdn/caching/purge` — purge the entire pull-zone cache. Scope `sites:write` (+ modify role). Sync.

---

### Sites / Cache

**Base route:** `/api/sites/:site_id/cache`. The `:type` segment is the cache layer: `redis`, `nginx`, `bunny`, or `all`. Unknown type → `422` `{"error":"unknown_cache_type","allowed":[...]}`.

- `GET .../cache` — status. Scope `sites:read`. → `{ "bunny": true, "nginx": true, "redis": false }`
- `PATCH .../cache/:type` — enable layer. Scope `sites:write`. **Async `202`.**
- `DELETE .../cache/:type` — disable layer. Scope `sites:write` + destroy role. **Async `202`.**
- `DELETE .../cache/:type/purge` — purge layer. Scope `sites:write`. **Async `202`.**

Async responses: `{ "task_id": 12345, "status": "PENDING", "cache_type": "nginx" }`. Poll the task.

---

### Sites / Edge Rules

**Base route:** `/api/sites/:site_id/edge_rules` — scopes `sites:read` / `sites:write`. All actions require **CDN active** (`409 cdn_not_active`). `:id` is the rule **Guid**. Sync; responses pass through Bunny.

- `GET .../edge_rules` — list
- `POST .../edge_rules` — create. **`201`**. Body wrapped in `edge_rule`:

| Param | Type | Notes |
|-------|------|-------|
| `Guid` | String | Omit to create |
| `ActionType` | Integer | 0–34 (e.g. 0=ForceSSL, 1=Redirect, 2=OriginUrl, 4=BlockRequest, 5=SetResponseHeader, 23=DisableWAF, 28=DisableShield) |
| `ActionParameter1/2/3` | String | |
| `TriggerMatchingType` | Integer | How the rule's `Triggers` combine: `0`=MatchAny, `1`=MatchAll, `2`=MatchNone |
| `Description` | String | |
| `Enabled` | Boolean | |
| `OrderIndex` | Integer | |
| `Triggers` | Array<Object> | Each: `{ Type (0=Url,1=RequestHeader,2=ResponseHeader,3=UrlExtension,4=CountryCode,5=RemoteIP,6=UrlQueryString,7=RandomChance,8=StatusCode,9=RequestMethod,10=CookieValue,11=CountryStateCode), PatternMatchingType (0=MatchAny,1=MatchAll,2=MatchNone), Parameter1, PatternMatches:[String] }`. **`PatternMatches` holds up to 5 values** per condition (Bunny's per-condition maximum); its `PatternMatchingType` sets how those values combine. |
| `ExtraActions` | Array<Object> | `{ ActionType, ActionParameter1/2/3 }` — additional actions applied with the primary action |

- `PATCH .../edge_rules/:id` — update (Guid from URL). **`200`**. **Full replace**: omitted fields are cleared (send the complete rule). The MCP `update_edge_rule` tool differs — it merges.
- `DELETE .../edge_rules/:id` — delete. Scope `sites:write` + destroy role. **`204`**.
- `PATCH .../edge_rules/:id/enabled` — toggle. Body `{ "enabled": false }`. **`200`**.

System-managed rules (Description prefixed `CPRESS -`) are filtered from the list and are not customer-editable.

---

### Sites / Logs

**Base route:** `/api/sites/:site_id/logs` — scope `sites:read`. Require **CDN active** (`409 cdn_not_active`).

- `GET .../logs/cdn` — CDN access logs. Query: `from`, `to` (ISO 8601); or `period` (`1h`,`6h`,`24h`,`72h`, used only if `from`/`to` blank); filters `status`, `cache_status`, `country`, `url_contains`; `limit` (default 100, max 1000), `offset`, `order` (`asc`/`desc`). Errors: `422 invalid_period`, `422 invalid_range`/`range_exceeds_3_days`, `502` upstream.
- `GET .../logs/cdn/summary` — aggregated summary (same query params). `502` on upstream error.
- `GET .../logs/origin` — origin server logs. Query: `date`. `502` on upstream error.

---

### Sites / Metrics / CDN

`POST /api/sites/:site_id/metrics/cdn` — CDN traffic/performance metrics. Scope `sites:read`.
```json
{ "period_start": 1704067200, "step": "hourly" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `period_start` | Integer | Yes* | Unix timestamp (>3 months old → 422) |
| `step` | String | No | Only `hourly` is special-cased (hourly buckets); any other value (incl. `monthly`) is treated as non-hourly |
| `period` | String | No | Preset `12h`/`24h`/`7d`/`30d`; `period_start` takes precedence |

\* Either `period_start` or a valid `period`. Errors use the `{"errors":[...]}` array shape (not a `"code"`): `409` `{"errors":["CDN Not active"]}` when CDN not active; `422` `{"errors":["Invalid period_start"]}`/`{"errors":["Invalid period"]}` for bad/missing period; `502` `{"errors":["Error loading metrics"]}` upstream.

**Response fields** include: `TotalBandwidthUsed`, `TotalOriginTraffic`, `AverageOriginResponseTime`, `TotalRequestsServed`, `CacheHitRatio`, and chart objects `OriginResponseTimeChart`, `BandwidthUsedChart`, `BandwidthCachedChart`, `CacheHitRateChart`, `RequestsServedChart`, `GeoTrafficDistribution`, `Error3xxChart`, `Error4xxChart`, `Error5xxChart`, `PullRequestsPulledChart`, `OriginShieldBandwidthUsedChart`, `OriginShieldInternalBandwidthUsedChart`, `OriginTrafficChart`.
