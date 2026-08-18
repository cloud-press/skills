# Tasks & Resource Metrics

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### Tasks

#### Per-site: `/api/sites/:site_id/tasks`
- `GET .../tasks` — up to 100 most recent (bare array). Scope `sites:read`.
- `GET .../tasks/:filter/filter` — filter by `OK`, `PENDING`, `RUNNING`, `CANCELLED`, `PAUSED`, `FAILED`, `TODAY`.
- `GET .../tasks/:id` — one task. 404 → `{"errors":["Unknown task"]}`.
```json
{ "id": 123, "name": "site:create", "data": "...", "labels": {}, "status": "OK",
  "start_on": "...", "end_on": "...", "created_at": "...", "updated_at": "...",
  "performed_by": { "id": "<guid>", "name": "Jane Doe", "email": "jane@example.com" } }
```

#### Global: `/api/tasks`
- `GET /api/tasks` — tasks from the last 3 days (scoped to account if `X-Auth-Account` set).
- `GET /api/tasks/:id`:
```json
{ "task": { "id": 123, "name": "site:create", "title": "Create Site", "status": "OK", "data": "...",
  "start_on": "...", "end_on": "...", "user": { "id": "<guid>", "email": "jane@example.com" },
  "accounts": [ { "id": "<guid>", "name": "Acme" } ], "sites": [ { "id": "<guid>", "name": "my-site" } ],
  "orders": [ { "id": "<uuid>", "status": "completed" } ] } }
```

---

### Sites / Metrics / Resources

**Base route:** `/api/sites/:site_id/metrics/resources` — scope `sites:read`.

#### GET .../metrics/resources — realtime snapshot
```json
{ "total_storage": 15.5,
  "wordpress": { "cpu": 12.5, "storage": 8.3, "memory": 256.0 },
  "mysql": { "cpu": 3.2, "storage": 2.1, "memory": 128.0 } }
```
CPU = % of plan allocation; storage in GB; memory in MB.

#### POST .../metrics/resources — historical
```json
{ "kind": ["cpu", "memory"], "period_start": 1704067200, "period_end": 1704153600, "step": "5m" }
```
| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `kind` | Array | Yes | `cpu`, `cpu_throttled`, `memory`, `memory_throttled`, `storage`. Empty → `422` `{"errors":["Invalid kind."]}`; unknown value → `422` `{"errors":["Invalid kind: ..."]}` |
| `period_start` | Integer | Yes | Unix timestamp; must be within the last 1 month |
| `period_end` | Integer | Yes | Unix timestamp; must also be within the last 1 month and `> period_start` |
| `step` | String | No | Default `1m` |

Error bodies use the `{"errors":[...]}` array shape: `422` for invalid `kind` or out-of-range period bounds; `502` `{"errors":["Error connecting to metric service"]}` / `{"errors":["Fatal error"]}` on upstream failure; a catch-all `400` `{"errors":["Fatal Error"]}` on unexpected errors.

```json
{ "wordpress": { "id": 1, "name": "wordpress", "image": "cloudpress/wordpress:latest",
  "resources": { "cpu": [[1704067200, 12.5]], "memory": [[1704067200, 256.0]], "storage": 8.3 } } }
```
Time series are `[unix_timestamp, value]` pairs; `storage` is always a single current value.

---

### Webhooks / Tasks

**Base route:** `/api/webhooks/task` — async callback endpoint for task completion. **Requires `X-Auth-Account`. OAuth-blocked.**

- `GET /api/webhooks/task` — connectivity test; returns `{ "ip_address": "<request ip>" }`.
- `POST /api/webhooks/task/:id` — update a task with a result.
  ```json
  { "data": "Task output or result payload", "success": true }
  ```
  | Param | Type | Required | Notes |
  |-------|------|----------|-------|
  | `data` | Any | No | Appended to the task's data |
  | `success` | Boolean | Yes | `true` → `OK`; `false` → `FAILED` |

  Always returns `200` (idempotent — duplicate callbacks are de-duplicated by digest), regardless of whether the task ID exists.
