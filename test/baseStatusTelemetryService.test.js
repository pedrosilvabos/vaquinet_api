import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  baseStatusDigest,
  canonicalBaseStatusEvent,
  createBaseStatusTelemetryHandlers,
} from "../services/oPastor/baseStatusTelemetryService.js";

const BASE_A = "base_001";
const BASE_B = "base_002";
const TOKEN_A = "token-a";
const TOKEN_B = "token-b";

class FakeSupabase {
  constructor() {
    this.rows = [];
    this.failNextWrite = false;
    this.sequence = 0;
    this.upsertOptions = [];
  }

  from(table) {
    return new FakeQuery(this, table);
  }

  nextId() {
    this.sequence += 1;
    return `00000000-0000-4000-8000-${String(this.sequence).padStart(12, "0")}`;
  }
}

class FakeQuery {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.filters = [];
    this.orders = [];
    this.maxRows = Infinity;
    this.operation = "select";
    this.payload = null;
  }

  select() { return this; }
  eq(key, value) { this.filters.push((row) => row[key] === value); return this; }
  not(key, operator, value) {
    assert.equal(operator, "is");
    assert.equal(value, null);
    this.filters.push((row) => row[key] != null);
    return this;
  }
  order(key, { ascending }) { this.orders.push([key, ascending]); return this; }
  limit(value) { this.maxRows = value; return this; }
  or(expression) { this.cursorExpression = expression; return this; }
  upsert(rows, options) {
    this.operation = "upsert";
    this.payload = rows[0];
    this.db.upsertOptions.push(options);
    return this;
  }
  insert(rows) { this.operation = "insert"; this.payload = rows[0]; return this; }

  async maybeSingle() {
    const result = await this.execute();
    if (result.error) return result;
    return { data: result.data?.[0] ?? null, error: null };
  }

  then(resolve, reject) { return this.execute().then(resolve, reject); }

  async execute() {
    if (this.table !== "base_status") throw new Error(`unexpected table ${this.table}`);
    if (this.operation === "insert" || this.operation === "upsert") {
      if (this.db.failNextWrite) {
        this.db.failNextWrite = false;
        return { data: null, error: new Error("simulated persistence failure") };
      }
      const existing = this.db.rows.find((row) =>
        row.base_id === this.payload.base_id &&
        row.producer_namespace === this.payload.producer_namespace &&
        row.event_key === this.payload.event_key &&
        row.event_key != null,
      );
      if (this.operation === "upsert" && existing) return { data: [], error: null };
      const row = {
        id: this.db.nextId(),
        status_type: "STATUS",
        created_at: new Date(Date.UTC(2026, 11, 24, 18, 30, 0) + this.db.sequence * 1000).toISOString(),
        ...this.payload,
      };
      this.db.rows.push(row);
      return { data: [row], error: null };
    }

    let rows = this.db.rows.filter((row) => this.filters.every((filter) => filter(row)));
    if (this.cursorExpression) {
      const match = this.cursorExpression.match(
        /^observed_at\.lt\.(.+),and\(observed_at\.eq\.(.+),id\.lt\.([0-9a-f-]+)\)$/,
      );
      assert.ok(match, "uses observed_at/id keyset cursor");
      rows = rows.filter((row) =>
        row.observed_at < match[1] ||
        (row.observed_at === match[2] && row.id < match[3]),
      );
    }
    rows = [...rows].sort((a, b) => {
      for (const [key, ascending] of this.orders) {
        const left = a[key] ?? "";
        const right = b[key] ?? "";
        if (left === right) continue;
        const comparison = left < right ? -1 : 1;
        return ascending ? comparison : -comparison;
      }
      return 0;
    });
    return { data: rows.slice(0, this.maxRows), error: null };
  }
}

function makeHarness() {
  const db = new FakeSupabase();
  const access = new Map([
    [TOKEN_A, new Set([BASE_A])],
    [TOKEN_B, new Set([BASE_B])],
  ]);
  const handlers = createBaseStatusTelemetryHandlers({
    getDb: () => db,
    isBaseAuthorized: async (_db, tokenId, baseId) => access.get(tokenId)?.has(baseId) ?? false,
  });
  return { db, access, handlers };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function eventPayload(overrides = {}) {
  const {
    producer_namespace: producerNamespace = "base:install-01",
    event_key: eventKey = "42",
    ...eventOverrides
  } = overrides;
  const event = {
    base_id: BASE_A,
    observed_at: "2026-12-24T18:30:00.000Z",
    battery_mv: 3875,
    battery_percent: 45,
    ...eventOverrides,
  };
  return {
    ...event,
    producer_namespace: producerNamespace,
    event_key: eventKey,
    payload_digest: baseStatusDigest(event),
  };
}

function postRequest(body, tokenId = TOKEN_A) {
  return { body, tokenInfo: { id: tokenId } };
}

test("canonical digest has stable firmware test vectors", () => {
  const withEstimate = {
    base_id: BASE_A,
    observed_at: "2026-12-24T18:30:00.000Z",
    battery_mv: 3875,
    battery_percent: 45,
  };
  const withoutEstimate = { ...withEstimate, battery_percent: null };
  assert.equal(
    canonicalBaseStatusEvent(withEstimate),
    '{"base_id":"base_001","battery_mv":3875,"battery_percent":45,"observed_at":"2026-12-24T18:30:00.000Z"}',
  );
  assert.equal(
    baseStatusDigest(withEstimate),
    "sha256:d439c65b59b9d15b76cc6c477ced8b0656084e2cc16c77988fc6ceb1b3a4cb56",
  );
  assert.equal(
    baseStatusDigest(withoutEstimate),
    "sha256:f9f1af2aa202a17fcfdaefcae95fc66063d9e02c04668431c6fc7683ff56ffed",
  );
});

test("identified measurement persists once and returns coordinator-compatible receipts", async () => {
  const { db, handlers } = makeHarness();
  const req = postRequest(eventPayload());
  const first = response();
  await handlers.postBaseStatus(req, first);
  assert.equal(first.statusCode, 201);
  assert.deepEqual(first.body.storage, { status: "stored", event_id: db.rows[0].id });
  assert.equal(first.body.analysis.status, "complete");
  assert.equal(first.body.retryable, false);
  assert.equal(first.body.created_at, db.rows[0].created_at);
  assert.equal(db.rows[0].battery_mv, 3875);
  assert.equal(db.rows[0].status_data.battery_percent, 45);

  const replay = response();
  await handlers.postBaseStatus(req, replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.storage.status, "already_stored");
  assert.equal(replay.body.storage.event_id, first.body.storage.event_id);
  assert.equal(db.rows.length, 1);
  assert.deepEqual(db.upsertOptions[0], {
    onConflict: "base_id,producer_namespace,event_key",
    ignoreDuplicates: true,
  });
});

test("changed payload conflicts while same namespace/key on another Base remains isolated", async () => {
  const { db, access, handlers } = makeHarness();
  const first = response();
  await handlers.postBaseStatus(postRequest(eventPayload()), first);
  const changed = eventPayload({ battery_mv: 3900 });
  const conflict = response();
  await handlers.postBaseStatus(postRequest(changed), conflict);
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.storage, undefined);

  access.get(TOKEN_A).add(BASE_B);
  const crossBase = eventPayload({ base_id: BASE_B, battery_mv: 3875 });
  const crossConflict = response();
  await handlers.postBaseStatus(postRequest(crossBase), crossConflict);
  assert.equal(crossConflict.statusCode, 201);
  assert.notEqual(crossConflict.body.storage.event_id, first.body.storage.event_id);
  assert.equal(db.rows.length, 2);
});

test("invalid digest, invalid timestamp, and partial identity never fall back to legacy", async () => {
  const { db, handlers } = makeHarness();
  const invalidDigest = response();
  await handlers.postBaseStatus(
    postRequest({ ...eventPayload(), payload_digest: `sha256:${"0".repeat(64)}` }),
    invalidDigest,
  );
  assert.equal(invalidDigest.statusCode, 400);

  const partial = response();
  await handlers.postBaseStatus(postRequest({ base_id: BASE_A, event_key: "partial" }), partial);
  assert.equal(partial.statusCode, 400);

  const invalidDate = response();
  const invalidDateBody = eventPayload();
  invalidDateBody.observed_at = "2026-12-24T18:30:00Z";
  await handlers.postBaseStatus(postRequest(invalidDateBody), invalidDate);
  assert.equal(invalidDate.statusCode, 400);
  assert.equal(db.rows.length, 0);
});

test("authorization applies to identified and legacy writes", async () => {
  const { db, handlers } = makeHarness();
  const deniedEvent = response();
  await handlers.postBaseStatus(postRequest(eventPayload({ base_id: BASE_B })), deniedEvent);
  assert.equal(deniedEvent.statusCode, 403);
  assert.equal(db.rows.length, 0);

  const deniedLegacy = response();
  await handlers.postBaseStatus(
    postRequest({ base_id: BASE_B, battery_voltage: 3.8 }),
    deniedLegacy,
  );
  assert.equal(deniedLegacy.statusCode, 403);
  assert.equal(db.rows.length, 0);
});

test("latest and history do not disclose data to an unbound token", async () => {
  const { handlers } = makeHarness();
  const latest = response();
  await handlers.getLatestBaseStatus(
    { params: { baseId: BASE_A }, tokenInfo: { id: TOKEN_B } },
    latest,
  );
  assert.equal(latest.statusCode, 403);
  const history = response();
  await handlers.getBaseStatusHistory(
    { params: { baseId: BASE_A }, query: { limit: "10" }, tokenInfo: { id: TOKEN_B } },
    history,
  );
  assert.equal(history.statusCode, 403);
});

test("persistence failure does not return a durable receipt", async () => {
  const { db, handlers } = makeHarness();
  db.failNextWrite = true;
  const res = response();
  await handlers.postBaseStatus(postRequest(eventPayload()), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.retryable, true);
  assert.equal(res.body.storage, undefined);
  assert.equal(db.rows.length, 0);
});

test("latest and history use observed time with deterministic keyset pagination", async () => {
  const { db, handlers } = makeHarness();
  const later = eventPayload({ event_key: "later", observed_at: "2026-12-24T18:30:02.000Z" });
  const earlier = eventPayload({ event_key: "earlier", observed_at: "2026-12-24T18:30:01.000Z" });
  const tied = eventPayload({ event_key: "tied", observed_at: "2026-12-24T18:30:02.000Z" });
  for (const body of [later, earlier, tied]) {
    body.payload_digest = baseStatusDigest(body);
    const res = response();
    await handlers.postBaseStatus(postRequest(body), res);
    assert.equal(res.statusCode, 201);
  }

  const latest = response();
  await handlers.getLatestBaseStatus(
    { params: { baseId: BASE_A }, tokenInfo: { id: TOKEN_A } },
    latest,
  );
  assert.equal(latest.body.data.observed_at, "2026-12-24T18:30:02.000Z");
  assert.equal(latest.body.data.id, db.rows[2].id);

  const firstPage = response();
  await handlers.getBaseStatusHistory(
    { params: { baseId: BASE_A }, query: { limit: "2" }, tokenInfo: { id: TOKEN_A } },
    firstPage,
  );
  assert.equal(firstPage.body.data.length, 2);
  assert.ok(firstPage.body.next_cursor);
  const secondPage = response();
  await handlers.getBaseStatusHistory(
    {
      params: { baseId: BASE_A },
      query: { limit: "2", cursor: firstPage.body.next_cursor },
      tokenInfo: { id: TOKEN_A },
    },
    secondPage,
  );
  assert.equal(secondPage.body.data.length, 1);
  assert.notEqual(firstPage.body.data[0].id, secondPage.body.data[0].id);
  assert.equal(secondPage.body.next_cursor, null);
});

test("legacy request retains response shape and migration supports upsert inference", async () => {
  const { db, handlers } = makeHarness();
  const res = response();
  await handlers.postBaseStatus(
    postRequest({ base_id: BASE_A, battery_voltage: 3.8, battery_percent: 45 }),
    res,
  );
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(db.rows[0].status_data.battery_voltage, 3.8);

  const migration = await readFile(
    new URL("../supabase/migrations/20261224120000_add_base_status_telemetry.sql", import.meta.url),
    "utf8",
  );
  assert.match(migration, /create unique index base_status_base_producer_event_key_uidx\s+on public\.base_status \(base_id, producer_namespace, event_key\);/i);
  assert.doesNotMatch(migration, /create unique index[^;]*\bwhere\b/is);
  assert.match(migration, /payload_digest is not null[\s\S]*battery_mv is not null/i);
});
