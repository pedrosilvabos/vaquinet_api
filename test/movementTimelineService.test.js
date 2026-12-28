import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMovementTimeline,
  buildMovementTimelineWindow,
  fetchMovementTimelineEvents,
  MOVEMENT_TIMELINE_PAGE_SIZE,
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

test('database query explicitly pages beyond Supabase default response cap', async () => {
  const offsets = [];
  const records = Array.from({ length: MOVEMENT_TIMELINE_PAGE_SIZE + 1 }, (_, id) => ({ id }));
  const supabase = {
    from() {
      const query = {
        select() { return this; }, eq() { return this; }, gte() { return this; },
        lte() { return this; }, order() { return this; },
        range(from, to) {
          offsets.push([from, to]);
          return Promise.resolve({
            data: records.slice(from, Math.min(to + 1, from + 500)),
            count: records.length,
            error: null,
          });
        },
      };
      return query;
    },
  };
  const result = await fetchMovementTimelineEvents(supabase, 'node-1', 'start', 'end');
  assert.equal(result.length, MOVEMENT_TIMELINE_PAGE_SIZE + 1);
  assert.deepEqual(offsets, [[0, 999], [500, 1499], [1000, 1999]]);
});
