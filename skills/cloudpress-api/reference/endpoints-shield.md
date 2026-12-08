# Shield (WAF, DDoS, Bots)

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Sites / Shield (WAF, DDoS, bots)

**Base route:** `/api/sites/:site_id/shield` — scopes `sites:read` / `sites:write`. Writes need `can_edit`; deletes need `can_destroy`. All calls are synchronous.

**Plan gate.** Every endpoint under this base route — the shield zone itself plus `bot_detection`, `known_bots`, `waf`, `waf_custom_rules`, `rate_limits`, `access_lists` and `events` — returns `403 {"error":"shield_not_in_plan"}` when the site's product doesn't include Shield. This describes the endpoints under this base route only; the `/api/sites/:site_id/metrics/shield` endpoints in the last section are outside it, and nothing here should be read as describing their plan behavior.

**Role is checked before plan.** The site-role filters run ahead of the plan gate, so a read-only collaborator on a site whose plan lacks Shield gets `403 {"errors":["Not Authorized"]}` and **never** sees `shield_not_in_plan`. The two 403s have different body shapes — an `errors` **array** for the role failure, an `error` **string** for the plan failure — so match on the shape, not just the status.

**`409 shield_not_active` / `502` upstream, with two exceptions.** Reads generally return `409 {"error":"shield_not_active"}` when the shield zone isn't provisioned and `502` on upstream failure. Two endpoints do **not** follow that rule, and both are called out in place below:

- `GET .../shield/waf` returns **`502`** — never a `409` — when the zone is missing or won't load (`{"error":"Not configured"}` when there is no pull zone).
- `GET .../shield/events` can never return `502`: upstream failure is reported as `409 shield_not_active`, indistinguishable from "no zone".

#### Shield zone
- `GET /api/sites/:site_id/shield` — config summary
  ```json
  { "active": true, "plan": "advanced",
    "waf": { "enabled": true, "execution_mode": 0, "disabled_rules": [], "log_only_rules": [], "learning_mode": false, "learning_mode_until": "..." },
    "ddos": { "sensitivity": 0, "execution_mode": null, "challenge_window": 3600 },
    "whitelabel_response_pages": false }
  ```
  `active` mirrors `waf.enabled`: a zone you deactivated with `DELETE` still answers `200` here, with `active: false`.
- `POST /api/sites/:site_id/shield` — activate (creates the zone). **`201`**.
  - No pull zone on the site → **`409 {"error":"shield_not_active"}`**. There is no `cdn_not_active` anywhere in the Shield path; a client branching on that literal never matches. The absence of a CDN pull zone surfaces here as `shield_not_active`, the same literal you get for "zone not provisioned".
  - Zone **already active** → **`502 {"error":"Shield Zone already exists"}`**, not a `409` and not a `2xx`. Activation is not idempotent: re-POSTing a live zone is an error, and a `502` here does not mean the upstream is unhealthy. A zone you deactivated with `DELETE` still exists, so it returns this same `502`; turn it back on with `PATCH` (`waf_enabled`, `ddos_sensitivity`).
- `PATCH /api/sites/:site_id/shield` — update. Params (all optional): `learning_mode`, `waf_enabled`, `waf_execution_mode`, `waf_disabled_rules[]`, `waf_log_only_rules[]`, `ddos_sensitivity`, `ddos_execution_mode`, `ddos_challenge_window`, `whitelabel_response_pages`. The two rule lists are arrays of rule-**ID strings**, not integers. The Shield plan follows the site's package and cannot be set here: `plan_type` and `premium` are silently ignored. Turning `whitelabel_response_pages` **on** needs a premium package — on any other package it is silently ignored and the response shows it still off (turning it off is always allowed).
- `DELETE /api/sites/:site_id/shield` — deactivate (soft: disables WAF + DDoS).

#### Bot detection
- `GET .../shield/bot_detection` — config
- `PATCH .../shield/bot_detection` — **premium-only** (`403 shield_premium_required`). Params: `execution_mode`, `request_integrity_sensitivity`, `ip_address_sensitivity`, `browser_fingerprint_sensitivity`, `browser_fingerprint_aggression`, `browser_fingerprint_complex_enabled`.

#### Known bots
Per-category and per-bot actions for known crawlers (search engines, AI scrapers, link previews and so on). Not premium-gated: base-tier Shield can use all five routes. The write routes need `can_edit` (checked before the plan gate, like the rest of this base route).

- `GET .../shield/known_bots` — scope `sites:read`. Returns `{ "categories": [ … ] }` in the upstream camelCase shape, ordered by category id. Each category carries `category` (integer id), `categoryAction` (`0` none, `1` block, `2` allow) and `bots`; each bot carries `botId`, `userAgentMatch`, `isVerifiable`, `action` (`0` follow the category, `1` block, `2` allow, `3` ignore) and `bunnyDefaultAction` (the action a reset restores). Two internal categories (ids `0` and `255`) are never listed. Errors: `403 shield_not_in_plan`, `409 shield_not_active`, `502` upstream.
- `PATCH .../shield/known_bots/categories/:id` — scope `sites:write`. Param `action` (Integer): `0` none, `1` block, `2` allow. `:id` is a category id from the list (`1`–`7` are accepted). **Setting a category to block or allow clears every bot-level setting in that category that equals the new action, and that cannot be undone except by a reset.**
- `POST .../shield/known_bots/categories/:id/reset` — scope `sites:write`, no body. Puts the category back to `0`, then restores each bot whose action differs from its `bunnyDefaultAction`, one upstream call at a time. If one fails the response is `502` with `{"error":"Reset N of M bots: <reason>"}` and the bots already restored stay restored.
- `PATCH .../shield/known_bots/bots/:id` — scope `sites:write`. Param `action` (Integer): `0` follow the category, `1` block, `2` allow, `3` ignore. `:id` is a `botId` from the list.
- `POST .../shield/known_bots/bots/:id/reset` — scope `sites:write`, no body. Restores the bot's `bunnyDefaultAction`; a bot already behaving as its default is a successful no-op.

All four writes return **`200`** `{ "category": { … } }` — the affected category (for a bot, the one it belongs to) re-read in the same shape as the `GET`. If the write succeeded but the re-read failed, the response is `200` with the write's own result instead (a different shape: for a category reset `{"reset":N,"total":M}`, for the other writes the upstream result), so check that `category` is an object before reading it. Ids and actions must be integers (a JSON integer or a string of digits); anything else, an unknown category or bot id, or an out-of-range action returns **`422`** `{"error":"…","code":"invalid_input"}`. A write on a site whose zone isn't provisioned returns `409 {"error":"shield_not_active"}`; other upstream failures return `502`.

#### WAF
- `GET .../shield/waf` — WAF config. **Does not return `409`.** Every failure on this route lands on `502`: with no pull zone the body is `{"error":"Not configured"}`, and a genuine upstream failure returns the upstream error text under the same `error` key and the same status. So a `502` here cannot tell you which of the two happened — call `GET /api/sites/:site_id/shield` if you need to distinguish "not provisioned" from "upstream broken".
- `PATCH .../shield/waf` — params: `waf_enabled`, `waf_execution_mode` (0=Log, 1=Block), `waf_disabled_rules[]`, `waf_log_only_rules[]`. The two rule lists are arrays of rule-**ID strings** (not integers).
- `GET .../shield/waf/rules` — list managed WAF rules (bare array).

#### Custom WAF rules
- `GET .../shield/waf_custom_rules` — list
- `POST .../shield/waf_custom_rules` — **premium-only** (`403 shield_premium_required`). **`201`**. `rule_name` and `rule_description` follow the same character rule as rate limits ([below](#rate-limits)). Params: `rule_name`, `rule_description`, and `rule_configuration[action_type]` (1=Block,2=Log,3=Challenge,4=Allow,5=Bypass), `[variable_type]`, `[variable_subselector]`, `[operator_type]`, `[severity_type]` (0=NOTICE,1=WARNING,2=CRITICAL), `[value]`.
- `PATCH .../shield/waf_custom_rules/:id` — update (not premium-gated). `:id` must be digits only (`422` `invalid_input` `invalid_rule_id` otherwise) and must be one of this site's own rules (`404` `{"error":"rule not found","code":"not_found"}` otherwise; if the list cannot be read to check, the write is refused with `502`). The same two checks apply to `DELETE`.

  > **Partial updates are unsafe on this route — it silently resets the rule's whole configuration.** `rule_name` is sent only when present, but the `rule_configuration` object is rebuilt and transmitted **unconditionally**, from whatever the request supplied. A `PATCH` sending only `rule_name` therefore also writes `actionType: 0`, `operatorType: 0`, `severityType: 0`, `value: ""`, an empty `variableTypes` object and empty arrays for transformations and chained conditions — wiping the rule's matching logic. `0` isn't even a valid action type (the enum starts at `1`). An omitted `rule_description` is also sent as `""`, which clears the stored description. **Always read the rule first and re-send its complete `rule_configuration` and `rule_description` with every PATCH.** The rate-limits PATCH differs: it omits an unsupplied `rule_name` or `rule_configuration` instead of zeroing it, but it too clears the description when you leave it out.
- `DELETE .../shield/waf_custom_rules/:id` — **`204`** (destroy role).

#### Rate limits
- `GET .../shield/rate_limits` — list
- `POST .../shield/rate_limits` — **`201`**. Params: `rule_name`, `rule_description`, `rule_configuration` (open hash, forwarded to Bunny).
- `PATCH .../shield/rate_limits/:id` — update
- `DELETE .../shield/rate_limits/:id` — **`204`** (destroy role).

On `PATCH` and `DELETE`, `:id` must be digits only (`422` `invalid_input`, detail `invalid_rule_id`) and must be one of this site's own rate limits (`404` `{"error":"rule not found","code":"not_found"}`; if the list cannot be read to check, the write is refused with `502`).

**Name validation — rate limits and custom WAF rules.** On **`POST`/`PATCH .../shield/rate_limits` and `POST`/`PATCH .../shield/waf_custom_rules`**, `rule_name` and `rule_description` are checked before the upstream call: they may contain **only ASCII letters, numbers, and spaces** (hyphens, underscores, dots, and non-ASCII are rejected). A bad value returns **`422`** `{"error":"Rule name can only contain letters, numbers, and spaces. Please remove: -","code":"invalid_input"}` — the text names the offending characters, and a bad description produces a `"Description can only contain …"` sentence (both are joined if both fail). These four writes map a bad name to a `422` instead of a `502`.

> The check does **not** apply to the `name` on `access_lists`. Send a hyphenated or non-ASCII name there and it is forwarded upstream as-is, coming back as an opaque **`502`**. Apply the same character restriction client-side for every named Shield object.

#### Access lists
- `GET .../shield/access_lists` — list custom lists
- `GET .../shield/access_lists/enums` — enum values
- `GET .../shield/access_lists/:id` — view. A list id that is not digits only is refused with `422` `{"error":"invalid_list_id","code":"invalid_input"}`; this applies to view, update and delete.
- `POST .../shield/access_lists` — **`201`**. Params: `name`, `description`, `type` (Integer), `content` (newline-delimited), `checksum`.
- `PATCH .../shield/access_lists/:id` — update. **Accepts five params but sends only three.** `name`, `content` and `checksum` are forwarded upstream; **`description` and `type` are silently dropped** — permitted by the endpoint, accepted with a success response, and never written. There is no error and no warning. Neither field can be changed after creation through this route.
- `DELETE .../shield/access_lists/:id` — **`204`** (destroy role).

#### Events
- `GET .../shield/events` — event log. Query: `date` (`MM-DD-YYYY`, default today), `continue` (continuation token). Returns `{ "logs", "hasMoreData", "continuationToken", "startToken" }`.

  A `date` that is not a real `MM-DD-YYYY` date, or a `continue` token containing characters outside the base64 alphabet, is not sent upstream and is reported as the same `409` below.

  **This route never returns `502`.** It doesn't use the shared upstream-error responder: an upstream fetch that fails is mapped to `409 {"error":"shield_not_active"}`, exactly the same response as "this site has no shield zone". A `409` here is ambiguous — don't read it as proof the zone is missing, and don't treat it as permanent without re-checking `GET /api/sites/:site_id/shield`.

---

### Sites / Metrics / Shield

`GET /api/sites/:site_id/metrics/shield` and `.../metrics/shield/overview` — Shield stats for the past 28 days. Scope `sites:read`. Returns `409 shield_not_active` when there is no zone **or** the stats payload comes back empty.

**Both endpoints are served from a server-side cache with a 1-hour TTL**, shared between them and keyed per shield zone. Both read the same cached payload, so a configuration change is not reflected in either until the entry expires — these numbers can be up to an hour stale. Don't poll them to confirm a write landed; read the config endpoints instead.

- `metrics/shield`: `{ "ddos": [...], "bots": [...], "waf": [...] }` — each series `{ "name", "data": [ { "x": "2026-05-01", "y": 0 } ] }`. The series are `DDoS Logged`, `DDoS Verified`, `DDoS Blocked`, `DDoS Challenged` (under `ddos`), `Bots Logged`, `Bots Challenged` (under `bots`) and `WAF Triggered Events` (under `waf`).
- `metrics/shield/overview`: bare array `[ { "name": "DDoS Attacks", "data": [...] }, { "name": "WAF Triggers", "data": [...] } ]`.
