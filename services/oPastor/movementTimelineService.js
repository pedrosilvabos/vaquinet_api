import { decodeMotionWindowScores } from './behavior/motionWindowDecoder.js';

export const SUPPORTED_MOVEMENT_TIMELINE_RANGES = ['1h', '3h', '12h', '24h', '7d'];

const RANGE_MS = {
  '1h': 60 * 60 * 1000,
  '3h': 3 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

const MAX_BASE_RECEIVED_FUTURE_SKEW_MS = 5 * 60 * 1000;

function eventDataOf(event) {
  return event?.event_data && typeof event.event_data === 'object'
    ? event.event_data
    : {};
}

function asPositiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function normalizeRange(rawRange) {
  const range = typeof rawRange === 'string' && rawRange.trim()
    ? rawRange.trim()
    : '1h';

  if (!SUPPORTED_MOVEMENT_TIMELINE_RANGES.includes(range)) {
    return { ok: false, range };
  }

  return { ok: true, range, rangeMs: RANGE_MS[range] };
}

export function buildMovementTimelineWindow(rawRange, now = new Date()) {
  const parsed = normalizeRange(rawRange);
  if (!parsed.ok) return parsed;

  const rangeEnd = now;
  const rangeStart = new Date(rangeEnd.getTime() - parsed.rangeMs);
  const bufferStart = rangeStart;

  return {
    ok: true,
    range: parsed.range,
    rangeStart,
    rangeEnd,
    bufferStart,
  };
}

function motionWindowOf(event) {
  const motionWindow = eventDataOf(event).motion_window;
  return motionWindow && typeof motionWindow === 'object' ? motionWindow : null;
}

function upsertPoint(pointByTimestamp, point) {
  const existing = pointByTimestamp.get(point.timestamp);
  if (!existing) {
    pointByTimestamp.set(point.timestamp, point);
    return false;
  }

  if (point.event_created_at >= existing.event_created_at) {
    pointByTimestamp.set(point.timestamp, point);
    return true;
  }

  return false;
}

export function buildMovementTimeline(events, rawRange, now = new Date()) {
  const window = buildMovementTimelineWindow(rawRange, now);
  if (!window.ok) {
    return {
      ok: false,
      error: 'unsupported_range',
      supported_ranges: SUPPORTED_MOVEMENT_TIMELINE_RANGES,
    };
  }

  const pointByTimestamp = new Map();
  const meta = {
    events_read: Array.isArray(events) ? events.length : 0,
    events_with_motion_window: 0,
    events_without_placement: 0,
    events_skipped: 0,
    points_returned: 0,
    deduped_points: 0,
    range_start: window.rangeStart.toISOString(),
    range_end: window.rangeEnd.toISOString(),
    buffer_start: window.bufferStart.toISOString(),
  };

  for (const event of events ?? []) {
    const motionWindow = motionWindowOf(event);
    if (!motionWindow?.scores_hex) continue;

    meta.events_with_motion_window += 1;

    const intervalS = asPositiveNumber(motionWindow.interval_s);
    if (intervalS === null) {
      meta.events_skipped += 1;
      continue;
    }

    const eventCreatedAt = new Date(event.created_at);
    if (Number.isNaN(eventCreatedAt.getTime())) {
      meta.events_skipped += 1;
      continue;
    }

    const timestampState = event.base_received_at_state ?? 'legacy';
    let anchorAt;
    let timestampProvenance;
    if (timestampState === 'unavailable') {
      if (event.base_received_at != null) {
        meta.events_skipped += 1;
        continue;
      }
      meta.events_without_placement += 1;
      continue;
    }
    if (timestampState === 'recorded') {
      if (typeof event.base_received_at !== 'string' || !event.base_received_at.trim()) {
        meta.events_skipped += 1;
        continue;
      }
      anchorAt = new Date(event.base_received_at);
      if (Number.isNaN(anchorAt.getTime()) ||
          anchorAt.getTime() > eventCreatedAt.getTime() + MAX_BASE_RECEIVED_FUTURE_SKEW_MS) {
        meta.events_skipped += 1;
        continue;
      }
      timestampProvenance = 'base_received_at';
    } else if (timestampState === 'legacy' && event.base_received_at == null) {
      anchorAt = eventCreatedAt;
      timestampProvenance = 'created_at_estimate';
    } else {
      meta.events_skipped += 1;
      continue;
    }

    const decoded = decodeMotionWindowScores(motionWindow);
    const scores = decoded.decodedScores;
    if (!Array.isArray(scores) || scores.length === 0 || decoded.countMismatch) {
      meta.events_skipped += 1;
      continue;
    }

    const intervalMs = intervalS * 1000;
    const firstSampleAt = anchorAt.getTime() - ((scores.length - 1) * intervalMs);

    for (let index = 0; index < scores.length; index += 1) {
      const sampleAt = new Date(firstSampleAt + (index * intervalMs));
      if (sampleAt < window.rangeStart || sampleAt > window.rangeEnd) continue;

      const replaced = upsertPoint(pointByTimestamp, {
        timestamp: sampleAt.toISOString(),
        score: scores[index],
        node_event_id: event.id,
        interval_s: intervalS,
        sample_quality: decoded.sampleQuality,
        count_mismatch: decoded.countMismatch,
        timestamp_provenance: timestampProvenance,
        event_created_at: eventCreatedAt.toISOString(),
      });

      if (replaced) meta.deduped_points += 1;
    }
  }

  const items = [...pointByTimestamp.values()]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map(({ event_created_at: _eventCreatedAt, ...item }) => item);

  const intervals_s = [...new Set(items.map((item) => item.interval_s))].sort((a, b) => a - b);
  meta.points_returned = items.length;

  return {
    ok: true,
    range: window.range,
    range_start: window.rangeStart.toISOString(),
    range_end: window.rangeEnd.toISOString(),
    interval_s: intervals_s.length === 1 ? intervals_s[0] : null,
    intervals_s,
    items,
    meta,
  };
}

export function movementTimelineBufferStartIso(rawRange, now = new Date()) {
  const window = buildMovementTimelineWindow(rawRange, now);
  return window.ok ? window.rangeStart.toISOString() : null;
}

export const MOVEMENT_TIMELINE_PAGE_SIZE = 1000;
export const MOVEMENT_TIMELINE_MAX_EVENTS = 3000;
export const MOVEMENT_TIMELINE_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export function movementTimelineLimitResponse(error) {
  if (error?.code === 'movement_timeline_result_limit_exceeded') {
    return {
      status: 413,
      body: { error: error.code, max_events: MOVEMENT_TIMELINE_MAX_EVENTS },
    };
  }
  if (error?.code === 'movement_timeline_response_limit_exceeded') {
    return {
      status: 413,
      body: { error: error.code, max_response_bytes: MOVEMENT_TIMELINE_MAX_RESPONSE_BYTES },
    };
  }
  return null;
}

// The SQL function performs deterministic pages inside one PostgreSQL
// statement snapshot. One RPC avoids offset drift from concurrent inserts.
export async function fetchMovementTimelineEvents(supabase, nodeId, rangeStart, rangeEnd) {
  const { data, error } = await supabase.rpc('get_movement_timeline_events', {
    p_node_id: nodeId,
    p_range_start: rangeStart,
    p_range_end: rangeEnd,
  });
  if (error) {
    if (error.code === 'P0001' &&
        ['movement_timeline_result_limit_exceeded', 'movement_timeline_response_limit_exceeded']
          .includes(error.message)) {
      const limitError = new Error(error.message);
      limitError.code = error.message;
      throw limitError;
    }
    throw error;
  }
  if (!data || !Number.isInteger(Number(data.total_count)) || !Array.isArray(data.pages)) {
    throw new Error('Movement timeline query did not return an exact row count and pages');
  }
  const totalCount = Number(data.total_count);
  if (totalCount > MOVEMENT_TIMELINE_MAX_EVENTS) {
    const limitError = new Error('movement_timeline_result_limit_exceeded');
    limitError.code = 'movement_timeline_result_limit_exceeded';
    throw limitError;
  }
  const events = [];
  let expectedPage = 0;
  for (const page of data.pages) {
    if (!page || page.page !== expectedPage || !Array.isArray(page.rows) ||
        page.rows.length === 0 || page.rows.length > MOVEMENT_TIMELINE_PAGE_SIZE) {
      throw new Error('Movement timeline pagination returned an invalid or incomplete page');
    }
    events.push(...page.rows);
    expectedPage += 1;
  }
  if (events.length !== totalCount) {
    throw new Error('Movement timeline pagination stopped before all rows were read');
  }
  return events;
}
