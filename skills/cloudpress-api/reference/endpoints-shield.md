# Shield (WAF, DDoS, Bots)

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites / Shield (WAF, DDoS, bots)

**Base route:** `/api/sites/:site_id/shield` — scopes `sites:read` / `sites:write`. **Plan-gated**: `403 shield_not_in_plan` if the product lacks Shield. Reads `409 shield_not_active` if the shield zone isn't provisioned. Writes need `can_edit`; deletes need `can_destroy`. All sync. Upstream failures → `502`.

#### Shield zone
- `GET /api/sites/:site_id/shield` — config summary
  ```json
  { "active": true, "plan": "advanced",
    "waf": { "enabled": true, "execution_mode": 0, "disabled_rules": [], "log_only_rules": [], "learning_mode": false, "learning_mode_until": "..." },
    "ddos": { "sensitivity": 0, "execution_mode": null, "challenge_window": 3600 },
    "whitelabel_response_pages": false }
  ```
- `POST /api/sites/:site_id/shield` — activate (creates the zone). **`201`**. `409 cdn_not_active` if no pull zone.
- `PATCH /api/sites/:site_id/shield` — update. Params (all optional): `plan_type` (0–3) or `premium` (bool), `learning_mode`, `waf_enabled`, `waf_execution_mode`, `waf_disabled_rules[]`, `waf_log_only_rules[]`, `ddos_sensitivity`, `ddos_execution_mode`, `ddos_challenge_window`, `whitelabel_response_pages`.
- `DELETE /api/sites/:site_id/shield` — deactivate (soft: disables WAF + DDoS).

#### Bot detection
- `GET .../shield/bot_detection` — config
- `PATCH .../shield/bot_detection` — **premium-only** (`403 shield_premium_required`). Params: `execution_mode`, `request_integrity_sensitivity`, `ip_address_sensitivity`, `browser_fingerprint_sensitivity`, `browser_fingerprint_aggression`, `browser_fingerprint_complex_enabled`.

#### WAF
- `GET .../shield/waf` — WAF config
- `PATCH .../shield/waf` — params: `waf_enabled`, `waf_execution_mode` (0=Log, 1=Block), `waf_disabled_rules[]`, `waf_log_only_rules[]`. The two rule lists are arrays of rule-**ID strings** (not integers).
- `GET .../shield/waf/rules` — list managed WAF rules (bare array).

#### Custom WAF rules
- `GET .../shield/waf_custom_rules` — list
- `POST .../shield/waf_custom_rules` — **premium-only**. **`201`**. Params: `rule_name`, `rule_description`, and `rule_configuration[action_type]` (1=Block,2=Log,3=Challenge,4=Allow,5=Bypass), `[variable_type]`, `[variable_subselector]`, `[operator_type]`, `[severity_type]` (0=NOTICE,1=WARNING,2=CRITICAL), `[value]`.
- `PATCH .../shield/waf_custom_rules/:id` — update (not premium-gated).
- `DELETE .../shield/waf_custom_rules/:id` — **`204`** (destroy role).

#### Rate limits
- `GET .../shield/rate_limits` — list
- `POST .../shield/rate_limits` — **`201`**. Params: `rule_name`, `rule_description`, `rule_configuration` (open hash, forwarded to Bunny).
- `PATCH .../shield/rate_limits/:id` — update
- `DELETE .../shield/rate_limits/:id` — **`204`** (destroy role).

**Name validation:** `rule_name` and `rule_description` may contain **only ASCII letters, numbers, and spaces** (Bunny's allowed set; hyphens, underscores, dots, and non-ASCII are rejected). A bad value is caught pre-flight and returns **`422`** `{"error":"Rule name can only contain letters, numbers, and spaces."}` (or `"Rule description ..."`) — **not** a `502` from Bunny. This is the one Bunny-Shield write that maps an invalid input to 422 rather than 502.

#### Access lists
- `GET .../shield/access_lists` — list custom lists
- `GET .../shield/access_lists/enums` — enum values
- `GET .../shield/access_lists/:id` — view
- `POST .../shield/access_lists` — **`201`**. Params: `name`, `description`, `type` (Integer), `content` (newline-delimited), `checksum`.
- `PATCH .../shield/access_lists/:id` — update
- `DELETE .../shield/access_lists/:id` — **`204`** (destroy role).

#### Events
- `GET .../shield/events` — event log. Query: `date` (`MM-DD-YYYY`, default today), `continue` (continuation token). Returns `{ "logs", "hasMoreData", "continuationToken", "startToken" }`.

---

### Sites / Metrics / Shield

`GET /api/sites/:site_id/metrics/shield` and `.../metrics/shield/overview` — Shield stats for the past 28 days. Scope `sites:read`. Returns `409 shield_not_active` when there is no zone **or** the stats payload comes back empty.

- `metrics/shield`: `{ "ddos": [...], "bots": [...], "waf": [...] }` — each series `{ "name", "data": [ { "x": "2026-05-01", "y": 0 } ] }`.
- `metrics/shield/overview`: bare array `[ { "name": "DDoS Attacks", "data": [...] }, { "name": "WAF Triggers", "data": [...] } ]`.
