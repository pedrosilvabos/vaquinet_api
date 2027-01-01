import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMovementTimeline,
  buildMovementTimelineWindow,
  fetchMovementTimelineEvents,
  MOVEMENT_TIMELINE_PAGE_SIZE,
  MOVEMENT_TIMELINE_MAX_EVENTS,
  MOVEMENT_TIMELINE_MAX_RESPONSE_BYTES,
  movementTimelineLimitResponse,
  SUPPORTED_MOVEMENT_TIMELINE_RANGES,
} from '../services/oPastor/movementTimelineService.js';

const now = new Date('2026-03-29T01:30:00.000Z');

test('all supported ranges produce an explicit rolling UTC window', () => {
  const expectedMs = { '1h': 3600000, '3h': 10800000, '12h': 43200000, '24h': 86400000, '7d': 604800000 };
  assert.deepEqual(SUPPORTED_MOVEMENT_TIMELINE_RANGES, Object.keys(expectedMs));
  for (const [range, duration] of Object.entries(expectedMs)) {
    const window = buildMovementTimelineWindow(range, now);
    assert.equal(window.rangeEnd.toISOString(), now.toISOString());
    assert.equal(window.rangeStart.getTime(), now.getTime() - duration);
  }
  assert.equal(buildMovementTimeline([], '7d', now).range_start, '2026-03-22T01:30:00.000Z');
});

test('empty, malformed, count-mismatched, duplicate, and zero samples retain data quality', () => {
  const events = [
    { id: 'old', created_at: '2026-03-29T01:30:00Z', event_data: { motion_window: { interval_s: 60, valid: 2, scores_hex: '0005' } } },
    { id: 'new', created_at: '2026-03-29T01:30:00Z', event_data: { motion_window: { interval_s: 60, valid: 2, scores_hex: '0007' } } },
    { id: 'bad-count', created_at: '2026-03-29T01:30:00Z', event_data: { motion_window: { interval_s: 60, valid: 4, scores_hex: '010203' } } },
    { id: 'bad-hex', created_at: '2026-03-29T01:30:00Z', event_data: { motion_window: { interval_s: 60, valid: 2, scores_hex: 'zzzz' } } },
  ];
  const result = buildMovementTimeline(events, '1h', now);
  assert.deepEqual(result.items.map((item) => item.score), [0, 7]);
  assert.deepEqual(result.items.map((item) => item.node_event_id), ['new', 'new']);
  assert.equal(result.meta.deduped_points, 2);
});

test('six delayed 29-score rounds remain historically placed for GPS fix, timeout and disabled cases', () => {
  const events = Array.from({ length: 6 }, (_, round) => {
    const anchor = new Date(Date.parse('2027-01-01T00:30:00Z') + round * 30 * 60 * 1000);
    return {
      id: `round-${round}`,
      created_at: new Date(Date.parse('2027-01-01T06:00:00Z') + round * 10_000).toISOString(),
      base_received_at: anchor.toISOString(),
      base_received_at_state: 'recorded',
      event_data: {
        motion_window: { interval_s: 60, valid: 29, scores_hex: '01'.repeat(29) },
        gps_fix_success: [true, false, false][round % 3],
        gps_timeout: [false, true, false][round % 3],
        telemetry_flags: [1, 1, 0][round % 3],
      },
    };
  }).reverse(); // deliberately model out-of-order upload and retrieval
  const result = buildMovementTimeline(events, '3h', new Date('2027-01-01T03:00:00Z'));
  assert.equal(result.items.length, 174);
  assert.equal(result.items[0].timestamp, '2027-01-01T00:02:00.000Z');
  assert.equal(result.items.at(-1).timestamp, '2027-01-01T03:00:00.000Z');
  assert.ok(result.items.every(item => item.timestamp_provenance === 'base_received_at'));
  assert.equal(new Set(result.items.map(item => item.node_event_id)).size, 6);
});

test('legacy uses an explicitly estimated receipt anchor; unavailable is never fabricated', () => {
  const result = buildMovementTimeline([
    { id: 'legacy', created_at: now.toISOString(), event_data: { motion_window: { interval_s: 60, valid: 2, scores_hex: '0102' } } },
    { id: 'unavailable', created_at: now.toISOString(), base_received_at: null,
      base_received_at_state: 'unavailable', event_data: { motion_window: { interval_s: 60, valid: 2, scores_hex: '0304' } } },
  ], '1h', now);
  assert.equal(result.items.length, 2);
  assert.ok(result.items.every(item => item.node_event_id === 'legacy'));
  assert.ok(result.items.every(item => item.timestamp_provenance === 'created_at_estimate'));
  assert.equal(result.meta.events_without_placement, 1);
});

test('recorded timestamp must be plausible relative to backend receipt', () => {
  const result = buildMovementTimeline([{
    id: 'bad-future', created_at: now.toISOString(),
    base_received_at: new Date(now.getTime() + 6 * 60_000).toISOString(),
    base_received_at_state: 'recorded',
    event_data: { motion_window: { interval_s: 60, valid: 1, scores_hex: '01' } },
  }], '1h', now);
  assert.equal(result.items.length, 0);
  assert.equal(result.meta.events_skipped, 1);
});

test('motion windows anchored after range end are included when samples overlap the range', () => {
  const result = buildMovementTimeline([{
    id: 'crossing-window',
    created_at: '2027-01-01T06:00:00Z',
    base_received_at: '2027-01-01T03:20:00Z',
    base_received_at_state: 'recorded',
    event_data: { motion_window: { interval_s: 60, valid: 29, scores_hex: '01'.repeat(29) } },
  }], '3h', new Date('2027-01-01T03:00:00Z'));
  assert.equal(result.items.length, 9);
  assert.equal(result.items[0].timestamp, '2027-01-01T02:52:00.000Z');
  assert.equal(result.items.at(-1).timestamp, '2027-01-01T03:00:00.000Z');
});

test('invalid relational timestamp-state combinations are skipped', () => {
  const motion = { motion_window: { interval_s: 60, valid: 1, scores_hex: '01' } };
  const result = buildMovementTimeline([
    { id: 'recorded-null', created_at: now.toISOString(), base_received_at: null,
      base_received_at_state: 'recorded', event_data: motion },
    { id: 'unavailable-value', created_at: now.toISOString(), base_received_at: now.toISOString(),
      base_received_at_state: 'unavailable', event_data: motion },
    { id: 'legacy-value', created_at: now.toISOString(), base_received_at: now.toISOString(),
      base_received_at_state: 'legacy', event_data: motion },
  ], '1h', now);
  assert.equal(result.items.length, 0);
  assert.equal(result.meta.events_skipped, 3);
});

test('one RPC returns internally paged rows from one snapshot and exact count', async () => {
  const pages = [
    { page: 0, rows: Array.from({ length: MOVEMENT_TIMELINE_PAGE_SIZE }, (_, id) => ({ id: String(id) })) },
    { page: 1, rows: [{ id: 'last' }] },
  ];
  let calls = 0;
  const supabase = {
    async rpc(name, args) {
      calls += 1;
      assert.equal(name, 'get_movement_timeline_events');
      assert.deepEqual(args, { p_node_id: 'node-1', p_range_start: 'start', p_range_end: 'end' });
      return { data: { total_count: 1001, pages }, error: null };
    },
  };
  const result = await fetchMovementTimelineEvents(supabase, 'node-1', 'start', 'end');
  assert.equal(result.length, 1001);
  assert.equal(calls, 1);
});

test('the exact 3000-record ceiling remains complete across deterministic pages', async () => {
  const pages = Array.from({ length: 3 }, (_, page) => ({
    page,
    rows: Array.from({ length: MOVEMENT_TIMELINE_PAGE_SIZE }, (_, index) => ({ id: `${page}-${index}` })),
  }));
  const result = await fetchMovementTimelineEvents({
    async rpc() { return { data: { total_count: MOVEMENT_TIMELINE_MAX_EVENTS, pages }, error: null }; },
  }, 'node-1', 'start', 'end');
  assert.equal(result.length, 3000);
});

test('an oversized exact-count response fails rather than truncating', async () => {
  const supabase = { async rpc() { return { data: { total_count: 3001, pages: [] }, error: null }; } };
  await assert.rejects(
    fetchMovementTimelineEvents(supabase, 'node-1', 'start', 'end'),
    error => error.code === 'movement_timeline_result_limit_exceeded',
  );
});

test('RPC count and byte ceiling errors map to explicit 413 responses', () => {
  assert.deepEqual(movementTimelineLimitResponse({ code: 'movement_timeline_result_limit_exceeded' }), {
    status: 413,
    body: { error: 'movement_timeline_result_limit_exceeded', max_events: 3000 },
  });
  assert.deepEqual(movementTimelineLimitResponse({ code: 'movement_timeline_response_limit_exceeded' }), {
    status: 413,
    body: {
      error: 'movement_timeline_response_limit_exceeded',
      max_response_bytes: MOVEMENT_TIMELINE_MAX_RESPONSE_BYTES,
    },
  });
});

test('Postgres resource guard is bounded before JSON aggregation and allows seven days', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const migrationPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../supabase/migrations/20270101182422_add_base_received_at_to_node_events.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const candidateGuard = sql.indexOf('if candidate_count > 3000');
  const jsonAggregation = sql.indexOf('with candidates as (', candidateGuard);
  assert.ok(candidateGuard >= 0 && jsonAggregation > candidateGuard);
  assert.match(sql, /limit 3001[\s\S]*movement_timeline_result_limit_exceeded/i);
  assert.match(sql, /interval '7 days'[\s\S]*movement_timeline_range_exceeded/i);
  assert.match(sql, /candidate_response_bytes > 8388608[\s\S]*movement_timeline_response_limit_exceeded/i);
});

test('incomplete or nondeterministic SQL pages fail explicitly', async () => {
  const supabase = { async rpc() { return { data: { total_count: 2, pages: [{ page: 1, rows: [{ id: 'x' }] }] }, error: null }; } };
  await assert.rejects(fetchMovementTimelineEvents(supabase, 'node-1', 'start', 'end'), /invalid or incomplete page/);
});

test('historical SQL migration has both partial composite indexes and snapshot function', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const migrationPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../supabase/migrations/20270101182422_add_base_received_at_to_node_events.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /base_received_at timestamptz null/i);
  assert.match(sql, /base_received_at_state text not null default 'legacy'/i);
  assert.match(sql, /\(node_id, base_received_at, id\)[\s\S]*where base_received_at_state = 'recorded'/i);
  assert.match(sql, /\(node_id, created_at, id\)[\s\S]*where base_received_at_state = 'legacy'/i);
  assert.match(sql, /p_range_end \+ interval '131 minutes'/i);
  assert.match(sql, /get_movement_timeline_events[\s\S]*stable[\s\S]*security invoker/i);
  assert.match(sql, /both API ingestion paths accept legacy motion windows without a universal/i);
});
