# oPastor API Endpoints

Base URL:

- Local default: `http://localhost:10001`
- Production example: `https://vaquinet-api.onrender.com`

All JSON write routes require:

```http
Authorization: Bearer <API_TOKEN>
Content-Type: application/json
```

Read routes are currently public unless explicitly noted otherwise. Do not put secrets in this file.

## Base collar registry

Both registry routes require the normal Base/API bearer token. That token is
not a Supabase key.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/opastor/bases/:baseId/collar-registry?since_revision=<n>` | Return a full snapshot (`n=0`) or bounded revision delta for that Base |
| PUT | `/opastor/bases/:baseId/collar-registry` | Protected server/admin provisioning upsert |

GET returns:

```json
{
  "base_id": "base_001",
  "current_revision": 1,
  "mode": "snapshot",
  "records": [
    {"collar_id": "EEDD48F71668", "cow_id": "cow1", "active": true, "revision": 1}
  ]
}
```

`since_revision=0` always returns a snapshot. A normal delta returns records
whose revision is greater than `since_revision`; an oversized delta is
replaced with a snapshot. PUT accepts `collar_id`, `cow_id`, and optional
`active` (default true), then calls the server-side registry RPC.

---

## Health

### `GET /health`

Simple process check.

Example response:

```json
{
  "ok": true,
  "service": "opastor-api"
}
```

---

## Farm overview

### `GET /farm/overview`

Primary operational read endpoint for the mobile app. Returns all nodes with latest telemetry, nullable Phase 1 behavior analytics, last known coordinates, backend-derived status, and latest base statuses.

Example response:

```json
{
  "nodes": [
    {
      "id": "ESPCOW_cow_0",
      "name": "Cow 0",
      "tag_id": "cow_0",
      "birth_date": null,
      "breed": null,
      "status": "active",
      "created_at": "2026-04-29T10:00:00.000Z",
      "latest_event": {
        "id": "event_uuid",
        "node_id": "ESPCOW_cow_0",
        "base_id": "base_001",
        "event_type": "telemetry",
        "created_at": "2026-04-29T20:30:00.000Z",
        "event_data": {
          "telemetry_flags": 3,
          "latitude": 37.741,
          "longitude": -25.675,
          "motion_state": 2,
          "node_battery_voltage": 3.92,
          "isAlerted": false
        }
      },
      "derived_status": {
        "label": "Normal",
        "severity": "normal",
        "reason": null
      },
      "behavior": {
        "node_event_id": "event_uuid",
        "behavior_feature_id": "feature_uuid",
        "behavior_created_at": "2026-06-10T20:00:00.000Z",
        "movement_mode": "active_local",
        "sample_quality": "ok",
        "sample_count": 14,
        "valid_count": 14,
        "count_mismatch": false,
        "score_min": 30,
        "score_max": 55,
        "score_avg": 43.57142857142857,
        "score_range": 25,
        "score_stddev": 8.4,
        "quiet_ratio": 0,
        "active_ratio": 1,
        "spike_count": 0,
        "inactivity_candidate": false,
        "abnormal_activity_candidate": false
      },
      "last_lat": 37.741,
      "last_lng": -25.675
    }
  ],
  "bases": [
    {
      "base_id": "base_001",
      "status_type": "heartbeat",
      "created_at": "2026-04-29T20:30:00.000Z",
      "status_data": {
        "backhaul_name": "MEO",
        "backhaul_signal_percent": "80",
        "base_battery_percent": 92
      }
    }
  ]
}
```

### `derived_status` rules

Priority order:

1. `Offline` / `offline`
   - no latest event
   - or latest event older than the configured offline threshold
2. `Alerta` / `alert`
   - latest or recent event has explicit alert flag (`isAlerted`, `is_alerted`, `alertType`, `alert_type`)
3. `Atenção` / `attention`
   - node battery below `3.6V`
   - GPS expected by telemetry flags but latest fix is invalid/missing
   - `motion_state == 3` repeated in recent behavior window
   - repeated stillness in recent behavior window
4. `Normal` / `normal`
   - none of the above

Recent behavior is fetched in bulk from `node_events` for all nodes to avoid N+1 queries.

### `behavior` object

`behavior` is a nullable Phase 1 analytics object from `public.latest_node_behavior`. It is read-only display support for calibration and analysis, not diagnosis, prediction, or alerting. If the latest event has no matching behavior row yet, `behavior` is `null`.

Example REST probe:

```bash
curl http://localhost:10001/farm/overview
```

---

## Nodes

Mounted under `/opastor/nodes`.

`node_id` is an opaque API/database key. Historical examples below use legacy
`ESPCOW_*` values, but they are not a required API format. For an active Base
registry mapping, new Base telemetry is expected to use the logical `cow_id`
(for example `cow1`).

### `GET /opastor/nodes`

List nodes.

### `GET /opastor/nodes/:id`

Get one node by id.

### `GET /opastor/nodes/latest/:id`

Get latest node event.

### `GET /opastor/nodes/:id/events`

Get event history for a node.

### `GET /opastor/nodes/:id/activity?limit=20&include_gps=false`

Read-only compact activity timeline derived from existing `node_events.event_data`.

Query params:

- `limit`: default `20`, max `100`
- `include_gps`: default `false`; set `true` or `1` to include noisy `GPS fix` items

### `GET /opastor/nodes/:id/area-status`

Returns the latest valid GPS position evaluated against the enabled, farm-scoped
fences already stored by the API. Possible semantic states include:

- `inside_known_area` with `area: { id, name }`
- `outside_known_areas` with `area: null`
- `no_valid_position` with `position: null`
- `no_areas_configured` with `area: null`
- `multiple_matching_areas` when overlapping configured areas match
- `farm_scope_unavailable` when no safe farm scope is available

The endpoint reuses the existing latest-location rules and database geometry
RPCs. It returns structured data and does not localize the response.

Example response:

```json
{
  "node_id": "ESPCOW_cow_0",
  "items": [
    {
      "type": "motion",
      "label": "Walking",
      "severity": "normal",
      "created_at": "2026-04-29T20:30:00.000Z"
    },
    {
      "type": "battery",
      "label": "Low battery",
      "severity": "attention",
      "created_at": "2026-04-29T20:20:00.000Z"
    }
  ]
}
```

### `POST /opastor/nodes` 🔒

Create node.

Example body:

```json
{
  "id": "ESPCOW_cow_0",
  "name": "Cow 0",
  "tag_id": "cow_0",
  "birth_date": null,
  "breed": "Holstein",
  "status": "active"
}
```

### `PUT /opastor/nodes/:id` 🔒

Update node metadata.

### `DELETE /opastor/nodes/:id` 🔒

Delete node.

### `POST /opastor/nodes/batch` 🔒

Batch insert nodes.

Example body:

```json
{
  "data": [
    {
      "id": "ESPCOW_cow_0",
      "name": "Cow 0",
      "tag_id": "cow_0"
    }
  ]
}
```

### `POST /opastor/nodes/sensors` 🔒

Legacy sensor ingestion route. Keep for compatibility.

### `POST /opastor/nodes/telemetry/batch` 🔒

Base station telemetry ingestion. Persists canonical telemetry fields inside `event_data` without schema changes.

When a telemetry event includes `event_data.motion_window`, Phase 1 behavior analytics decodes `motion_window.scores_hex` and stores derived features in `public.behavior_features` after the raw `node_events` row is inserted. Raw `node_events` remains the source of truth; `behavior_features` is derived analytics data.

Behavior analysis is non-blocking. If feature extraction or insert fails, telemetry ingestion, MQTT publishing, push flow, and the HTTP response should continue. Phase 1 behavior analytics does not create alerts and does not change app-facing status.

`public.latest_node_behavior` is the read-only latest-node behavior display view. It joins `public.latest_node_events` to `public.behavior_features` for `feature_version = phase1_v1`, keeping latest node events visible even when behavior fields are still `null`.

Older motion-window telemetry may not have `behavior_features` rows unless it was ingested after the hook was added or a backfill is implemented later. Backfill is intentionally not implemented yet.

Example body:

```json
{
  "base_id": "base_001",
  "events": [
    {
      "node_id": "ESPCOW_cow_0",
      "event_type": "telemetry",
      "event_data": {
        "telemetry_flags": 3,
        "latitude": 37.741,
        "longitude": -25.675,
        "motion_state": 2,
        "motion_score": 61,
        "motion_window": {
          "avg": 45,
          "max": 163,
          "min": 3,
          "count": 14,
          "valid": 14,
          "spikes": 0,
          "interval_s": 60,
          "scores_hex": "1E161B111C1A11300352A3153965"
        },
        "lora_rssi": "-92",
        "lora_snr": "7.5",
        "node_battery_voltage": 3.92,
        "node_vbus": 1,
        "isAlerted": false
      }
    }
  ]
}
```

---

## Bases

Mounted under `/opastor/bases`.

### `POST /opastor/bases/status` 🔒

Base heartbeat/status ingestion. Existing legacy bodies retain their `{ "ok": true }`
response. Every write now requires a bearer token explicitly provisioned for the
submitted `base_id`.

Example body:

```json
{
  "base_id": "base_001",
  "status_type": "heartbeat",
  "battery_voltage": 3.8,
  "battery_percent": 45,
  "backhaul_name": "MEO",
  "backhaul_signal_percent": "80"
}
```

Identified Base battery measurement (new contract):

```json
{
  "base_id": "base_001",
  "producer_namespace": "base:install-01",
  "event_key": "42",
  "payload_digest": "sha256:d439c65b59b9d15b76cc6c477ced8b0656084e2cc16c77988fc6ceb1b3a4cb56",
  "observed_at": "2026-12-24T18:30:00.000Z",
  "battery_mv": 3875,
  "battery_percent": 45
}
```

`battery_percent` is an optional estimate. For digesting, it is normalized to
`null` when absent. `observed_at` must be canonical UTC with exactly three
fractional digits. The digest is SHA-256 over UTF-8 bytes of compact JSON with
keys in lexicographic order and no whitespace:

```text
{"base_id":"base_001","battery_mv":3875,"battery_percent":45,"observed_at":"2026-12-24T18:30:00.000Z"}
```

Test vector when `battery_percent` is absent/null:

```text
{"base_id":"base_001","battery_mv":3875,"battery_percent":null,"observed_at":"2026-12-24T18:30:00.000Z"}
sha256:f9f1af2aa202a17fcfdaefcae95fc66063d9e02c04668431c6fc7683ff56ffed
```

First persistence returns `201` and `storage.status = "stored"`; a matching
replay returns `200` and `"already_stored"`; a key reused with a different
digest returns `409` without a receipt. The receipt includes protocol version,
event key, digest, persisted event id, `analysis.status`, and `retryable: false`
for compatibility with the Base delivery coordinator. `created_at` is the
server receipt time; `observed_at` is supplied by the Base and is never
manufactured by the API.

Successful receipt example:

```json
{
  "protocol_version": 1,
  "event_key": "42",
  "payload_digest": "sha256:d439c65b59b9d15b76cc6c477ced8b0656084e2cc16c77988fc6ceb1b3a4cb56",
  "storage": { "status": "stored", "event_id": "550e8400-e29b-41d4-a716-446655440000" },
  "analysis": { "status": "complete" },
  "retryable": false,
  "observed_at": "2026-12-24T18:30:00.000Z",
  "created_at": "2026-12-24T18:30:02.000Z"
}
```

### Base status reads 🔒

| Method | Path | Behavior |
|---|---|---|
| GET | `/opastor/bases/:baseId/status/latest` | Latest identified measurement by `observed_at` |
| GET | `/opastor/bases/:baseId/status/history?limit=50&cursor=<opaque>` | Bounded keyset-paginated history, ordered by `observed_at DESC, id DESC` |

Both reads require a token authorized for the requested Base. Limits are capped
at 100. The existing farm overview continues to expose legacy `status_data`,
including `battery_percent`, while selecting identified Base status by
observation time rather than late arrival time.

---

## Alerts

Mounted under `/opastor/alerts`.

- `GET /opastor/alerts` - list alerts
- `POST /opastor/alerts` 🔒 - create alert
- `PATCH /opastor/alerts/:id/sent` 🔒 - mark alert sent

---

## Fences

Mounted under `/opastor/fences`.

- `GET /opastor/fences` - list fences
- `GET /opastor/fences/check` - check point against fences
- `GET /opastor/fences/:id` - get fence by UUID
- `POST /opastor/fences` 🔒 - create fence
- `PUT /opastor/fences/:id` 🔒 - update fence
- `DELETE /opastor/fences/:id` 🔒 - delete fence

Example create body:

```json
{
  "name": "North field",
  "points": [
    { "lat": 37.741, "lng": -25.675 },
    { "lat": 37.742, "lng": -25.676 },
    { "lat": 37.743, "lng": -25.674 }
  ]
}
```

---

## Config

Mounted under `/opastor/config`.

- `GET /opastor/config/:key` - read config key
- `POST /opastor/config` 🔒 - set config key
- `GET /opastor/config/fcm/token` - latest FCM token
- `POST /opastor/config/fcm/token` 🔒 - save FCM token

---

## Orders

Mounted under `/opastor/orders`.

- `GET /opastor/orders` - list orders
- `POST /opastor/orders` 🔒 - create order
- `GET /opastor/orders/mark/:id` - legacy mark complete route
- `GET /opastor/orders/mark-delivered/:odeId` - legacy mark delivered by node route

---

## Phonebook

Mounted under `/opastor/phonebook`.

- `GET /opastor/phonebook` - list contacts
- `POST /opastor/phonebook` 🔒 - add contact
- `DELETE /opastor/phonebook/:id` 🔒 - delete contact

---

## Trails

Mounted under `/trails`.

This route exists for compatibility. Check `routes/trails/` before extending it; current oPastor mobile work does not depend on it.

---

## Notes for implementers

- Do not change database schema casually; current telemetry extensions live in JSON fields.
- Keep `/farm/overview` as the app's primary operational read endpoint.
- Keep activity history read-only and derived from `node_events`.
- Keep behavior analysis out of routes; Phase 1 runs after telemetry persistence through `services/oPastor/behavior/behaviorAnalysisService.js`.
- Keep behavior analytics non-blocking. It must not break raw telemetry ingestion.
- Use `public.latest_node_behavior` for read-only latest telemetry plus Phase 1 behavior display data.
- Treat Phase 1 behavior outputs as calibration/analysis only, not animal-health diagnosis.
- Prefer adding fields over breaking existing response shape.
- Keep writes behind bearer auth.

## Activity baseline and field-transition endpoints

These routes are mounted by `index.js` and `routes/oPastor/index.js`:

| Method | Effective path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/opastor/animals/:animalId/activity-baseline` | current route is public | Latest personal-baseline assessment plus semantic `activity_interpretation`; returns `activity_baseline: null` when no assessment exists. |
| POST | `/opastor/farms/:farmId/field-transitions` | bearer | Records a `field_change` management event for canonical animal IDs and farm fences used as source/destination fields. The server calculates expiry. |

The write-route mount chain is:

```text
index.js
  -> app.use('/opastor', opastorRouter)
  -> routes/oPastor/index.js
  -> router.use('/farms', fieldTransitionRoutes)
  -> POST /:farmId/field-transitions
```

The effective URL is exactly `POST /opastor/farms/:farmId/field-transitions`.
It is not `/opastor/opastor/...` and is not under `/farm`.

The field-transition body is:

```json
{
  "animal_ids": ["<canonical animal id>"],
  "from_field_id": "<farm fence id or null>",
  "to_field_id": "<farm fence id>",
  "started_at": "<ISO timestamp>"
}
```

The baseline endpoint uses `maybeSingle()` on
`public.latest_animal_activity_baseline`, so a missing baseline is a valid
domain state. Database/query failures remain operational errors.

## Base status telemetry rollout and provisioning

`base_status` is accessed through the API service-role client. No Flutter or
other application code directly queries the table; Flutter obtains Base cards
through the existing farm overview API. The migration revokes table privileges
from `PUBLIC`, `anon`, and `authenticated` while retaining `service_role`
access. Do not put device/API bearer credentials in Flutter.

Provision each existing Base API token through the trusted database
administrative channel before deploying the new API. Do not paste token values
into SQL or logs. Resolve the token row by a reviewed, non-secret label or ID,
confirm its intended Base out of band, then grant the mapping:

```sql
-- Replace only with reviewed UUID and Base ID values; neither is a token.
insert into public.api_token_base_access (api_token_id, base_id)
values ('<api_tokens.id UUID>', '<bases.id>')
on conflict (api_token_id, base_id) do nothing;
```

The mapping is intentionally not writable by the API or direct anon/authenticated
clients. Restrict its provisioning to trusted database administrators.

Deployment order:

1. Apply `20261224120000_add_base_status_telemetry.sql`.
2. Provision and verify token-to-Base mappings for existing Base callers.
3. Deploy the API version containing identified Base telemetry.
4. Verify legacy Base status calls still return `201 {"ok":true}` and that
   existing Flutter farm-overview cards still receive `status_data` fields.

Future Flutter history access should call the API history endpoint under farm
ownership authorization. It should use the user's authorized application
session, never a hardware bearer token; the current Base status model/card
remains compatible with the preserved `status_data` response.
