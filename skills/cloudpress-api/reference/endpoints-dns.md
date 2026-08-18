# DNS

> Reference file for the **cloudpress-api** skill. Authentication, OAuth scopes, error responses, the authorization model, and async patterns are in [`../SKILL.md`](../SKILL.md).

---

### DNS Zones

**Base route:** `/api/dns_zones` — scopes `dns:read` / `dns:write`.

#### GET /api/dns_zones — list
#### GET /api/dns_zones/:id — view zone with records

```json
{
  "dns_zone": {
    "id": "<guid>", "name": "example.com",
    "dnssec": false, "dnssec_data": null,
    "account": { "id": "<guid>", "name": "Acme" },
    "records": [ ... ],
    "nameservers": ["ns1.cloudpress.com", "ns2.cloudpress.com"],
    "created_at": "...", "updated_at": "..."
  }
}
```

`dnssec_data` when enabled: `{ "Enabled", "DsRecord", "Digest", "DigestType", "Algorithm", "PublicKey", "KeyTag", "Flags", "DsConfigured" }`.

#### POST /api/dns_zones — create zone
**Requires `X-Auth-Account`** (the zone's account comes from `Current.account`) — missing header → **`400`** `{"errors":["Missing X-Auth-Account"]}`. Also requires **edit access** on that account, else **`403`** `{"errors":["Not Authorized"]}`. Only `name` is accepted:
```json
{ "dns_zone": { "name": "example.com" } }
```

#### PATCH /api/dns_zones/:id — toggle DNSSEC
```json
{ "dns_zone": { "dnssec": true } }
```

#### DELETE /api/dns_zones/:id — delete zone. Returns **`202`**.

#### GET /api/dns_zones/:id/dns_stats — DNS query statistics
Optional `date_from` / `date_to` (ISO 8601; default last 14 days).
```json
{
  "total": 12345,
  "series": [ { "name": "queries", "data": [[1704067200000, 42], ...] } ],
  "date_from": "...", "date_to": "..."
}
```
`502` if the zone is unprovisioned or upstream fails.

---

### DNS Zone Records

**Base route:** `/api/dns_zones/:dns_zone_id/records` — scopes `dns:read` / `dns:write`.

- `GET .../records` — list
- `GET .../records/:id` — view

```json
{
  "dns_record": {
    "id": "<guid>", "record_type": 1, "ttl": 300, "value": "192.0.2.1",
    "name": "@", "priority": null, "weight": null, "port": null,
    "flags": null, "record_tag": null, "comment": "Main A record",
    "site": null, "created_at": "...", "updated_at": "..."
  }
}
```

#### POST .../records — create

| Param | Type | Required | Notes |
|-------|------|----------|-------|
| `record_type` | Integer | Yes | Record type code |
| `ttl` | Integer | No | |
| `value` | String | No | Record value/target |
| `name` | String | No | Subdomain or `@` |
| `priority` | Integer | No | MX, SRV |
| `weight` | Integer | No | SRV |
| `port` | Integer | No | SRV |
| `flags` | String | No | CAA |
| `record_tag` | String | No | CAA |
| `comment` | String | No | |

Create returns **`200`** with the `dns_record` body (renders `show`, not `201`).

#### PATCH .../records/:id — update
Permits `ttl, value, priority, weight, port, flags, record_tag, comment` (not `name` or `record_type`). Returns **`202`** with no body.

#### DELETE .../records/:id — delete. Returns **`202`** with no body.
