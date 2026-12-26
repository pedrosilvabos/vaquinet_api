import test from 'node:test';
import assert from 'node:assert/strict';

import { getOverview } from '../services/oPastor/farmService.js';
import activityBaselineService, {
  processBehaviorFeature,
} from '../services/oPastor/activityBaselineService.js';

function query(data, error = null) {
  const filters = [];
  const nullFilters = [];
  const orders = [];
  let maxRows = null;
  const resultData = () => {
    let rows = Array.isArray(data) ? [...data] : data;
    if (Array.isArray(rows)) {
      for (const [field, value] of filters) rows = rows.filter((row) => row?.[field] === value);
      for (const [field, isNull] of nullFilters) rows = rows.filter((row) => (row?.[field] == null) === isNull);
      for (const { field, ascending, nullsFirst } of [...orders].reverse()) {
        rows.sort((a, b) => {
          const av = a?.[field] ?? null;
          const bv = b?.[field] ?? null;
          if (av == null || bv == null) {
            if (av == null && bv == null) return 0;
            return (av == null ? (nullsFirst ? -1 : 1) : (nullsFirst ? 1 : -1));
          }
          const cmp = typeof av === 'string' && field.endsWith('_at')
            ? Date.parse(av) - Date.parse(bv)
            : String(av).localeCompare(String(bv));
          return ascending ? cmp : -cmp;
        });
      }
      if (maxRows != null) rows = rows.slice(0, maxRows);
    }
    return rows;
  };
  const chain = {
    select() { return chain; },
    eq(field, value) { filters.push([field, value]); return chain; },
    gte() { return chain; },
    lt() { return chain; },
    order(field, options = {}) { orders.push({ field, ascending: options.ascending !== false, nullsFirst: options.nullsFirst === true }); return chain; },
    limit(count) { maxRows = count; return chain; },
    is(field, value) { nullFilters.push([field, value === null]); return chain; },
    not(field, operator, value) { nullFilters.push([field, value !== null]); return chain; },
    in() { return chain; },
    maybeSingle() { return Promise.resolve({ data: resultData(), error }); },
    single() { return Promise.resolve({ data: resultData(), error }); },
    then(resolve, reject) { return Promise.resolve({ data: resultData(), error }).then(resolve, reject); },
  };
  return chain;
}

function baselineDb({ history = [], previous = null, baselineError = null } = {}) {
  const writes = [];
  const db = {
    writes,
    from(table) {
      if (table === 'animals') return query({ id: 'animal-1', farm_id: 'farm-1' });
      if (table === 'farms') return query({ id: 'farm-1', timezone: 'Atlantic/Azores' });
      if (table === 'behavior_features') return query(history);
      if (table === 'activity_baselines') {
        return {
          upsert(payload) {
            writes.push({ table, payload });
            return Promise.resolve({ data: payload, error: baselineError });
          },
        };
      }
      if (table === 'activity_baseline_assessments') {
        const builder = query(previous);
        builder.upsert = (payload) => {
          writes.push({ table, payload });
          return {
            select() {
              return {
                single() {
                  return Promise.resolve({ data: { id: 'assessment-1', ...payload }, error: baselineError });
                },
              };
            },
          };
        };
        return builder;
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
  return db;
}

test('first valid quality-approved feature persists insufficient_data with no history', async () => {
  const db = baselineDb();
  const result = await processBehaviorFeature({
    id: 'feature-1',
    node_event_id: 'event-1',
    animal_id: 'animal-1',
    created_at: '2026-10-05T12:00:00.000Z',
    sample_quality: 'ok',
    count_mismatch: false,
    valid_count: 30,
    score_avg: 18,
  }, { db, evaluatedAt: '2026-10-05T12:00:00.000Z' });

  assert.equal(result.status, 'persisted');
  assert.equal(result.assessment.status, 'insufficient_data');
  assert.equal(result.assessment.assessment, 'insufficient_data');
  assert.equal(result.assessment.sample_days, 0);
  assert.equal(db.writes.length, 2);
  assert.equal(db.writes[1].payload.animal_id, 'animal-1');
});

test('baseline query failure is not converted into a missing-history result', async () => {
  const db = baselineDb();
  db.from = (table) => {
    if (table === 'animals') return query({ id: 'animal-1', farm_id: 'farm-1' });
    if (table === 'farms') return query({ id: 'farm-1', timezone: 'Atlantic/Azores' });
    if (table === 'behavior_features') return query(null, { message: 'history query failed', code: '42501' });
    throw new Error(`Unexpected table: ${table}`);
  };

  await assert.rejects(
    processBehaviorFeature({
      id: 'feature-1',
      node_event_id: 'event-1',
      animal_id: 'animal-1',
      created_at: '2026-10-05T12:00:00.000Z',
      sample_quality: 'ok',
      count_mismatch: false,
      valid_count: 30,
      score_avg: 18,
    }, { db, evaluatedAt: '2026-10-05T12:00:00.000Z' }),
    (error) => error?.message === 'history query failed',
  );
});

function overviewDb({ baseline = [], baselineError = null, assignments = [], bases = [], baseStatus = [], nodes } = {}) {
  const publicResults = {
    nodes: nodes ?? [{ id: 'node-1', name: 'Demo Cow 01', created_at: '2026-10-01T00:00:00Z' }],
    node_gps_config: [],
    latest_node_events: [{
      id: 'event-1', node_id: 'node-1', base_id: 'base-1', event_type: 'STATUS',
      event_data: {}, created_at: '2026-10-05T12:00:00Z', animal_id: 'animal-1',
    }],
    latest_node_behavior: [],
    base_status: baseStatus,
    node_events: [],
  };
  return {
    from(table) {
      if (table === 'latest_animal_activity_baseline') return query(baseline, baselineError);
      if (table === 'animal_node_assignments') return query(assignments);
      if (table === 'bases') return query(bases);
      return query(publicResults[table] ?? []);
    },
  };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('farm overview keeps animals and returns 200 when no baseline row exists', async () => {
  const res = response();
  await getOverview({}, res, {
    publicDb: overviewDb(),
    privilegedDb: overviewDb(),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.nodes.length, 1);
  assert.equal(res.body.nodes[0].activity_baseline, null);
  assert.equal(res.body.nodes[0].activity_interpretation.state, 'unavailable');
  assert.equal(res.body.herd_activity, null);
});

test('farm overview preserves operational failure when baseline lookup errors', async () => {
  const res = response();
  await getOverview({}, res, {
    publicDb: overviewDb(),
    privilegedDb: overviewDb({ baselineError: { message: 'baseline permission failed' } }),
  });

  assert.equal(res.statusCode, 500);
  assert.match(res.body.details, /baseline permission failed/);
});

test('farm overview exposes semantic activity interpretation alongside the raw baseline', async () => {
  const res = response();
  await getOverview({}, res, {
    publicDb: overviewDb(),
    privilegedDb: overviewDb({
      baseline: [{
        animal_id: 'animal-1',
        farm_id: 'farm-1',
        status: 'learning',
        assessment: 'insufficient_data',
        candidate_assessment: null,
        data_quality: 'ok',
        time_bucket: '12:00-14:00',
        timezone: 'Atlantic/Azores',
        observed_at: '2026-10-05T12:00:00Z',
      }],
    }),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.nodes[0].activity_baseline.status, 'learning');
  assert.equal(res.body.nodes[0].activity_interpretation.state, 'learning');
  assert.equal(res.body.nodes[0].activity_interpretation.action, 'none');
});

test('farm overview returns only nodes and Base telemetry owned by the authorized farm', async () => {
  const res = response();
  await getOverview({ authorizedFarmId: 'farm-1' }, res, {
    publicDb: overviewDb({
      nodes: [
        { id: 'node-1', name: 'Farm 1 node', created_at: '2026-10-01T00:00:00Z' },
        { id: 'node-2', name: 'Farm 2 node', created_at: '2026-10-01T00:00:00Z' },
      ],
      assignments: [
        { animal_id: 'animal-1', node_id: 'node-1', farm_id: 'farm-1' },
        { animal_id: 'animal-2', node_id: 'node-2', farm_id: 'farm-2' },
      ],
      bases: [{ id: 'base-1' }],
    }),
    privilegedDb: overviewDb({
      assignments: [
        { animal_id: 'animal-1', node_id: 'node-1', farm_id: 'farm-1' },
        { animal_id: 'animal-2', node_id: 'node-2', farm_id: 'farm-2' },
      ],
      bases: [{ id: 'base-1' }],
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.nodes.map((node) => node.node_id), ['node-1']);
  assert.deepEqual(res.body.bases, []);
  assert.equal(res.body.herd_activity, null);
});

async function overviewBases(baseIds, baseStatus) {
  const res = response();
  const db = overviewDb({
    bases: baseIds.map((id) => ({ id })),
    baseStatus,
  });
  await getOverview({}, res, { publicDb: db, privilegedDb: db });
  assert.equal(res.statusCode, 200);
  return res.body.bases;
}

test('overview selects latest observed telemetry independently across cadences and ingestion order', async () => {
  const bases = await overviewBases(['frequent', 'slow'], [
    { id: 'f-old', base_id: 'frequent', observed_at: '2026-12-26T10:00:00Z', created_at: '2026-12-26T10:00:01Z', battery_percent: 40 },
    { id: 's-new', base_id: 'slow', observed_at: '2026-12-26T09:00:00Z', created_at: '2026-12-26T12:00:00Z', battery_percent: 77 },
    { id: 'f-new', base_id: 'frequent', observed_at: '2026-12-26T11:00:00Z', created_at: '2026-12-26T11:00:01Z', battery_percent: 80 },
  ]);
  assert.deepEqual(Object.fromEntries(bases.map((base) => [base.base_id, base.status_data.battery_percent])), {
    frequent: 80,
    slow: 77,
  });
});

test('duplicate observed timestamps use descending record ID as a deterministic tie-break', async () => {
  const bases = await overviewBases(['base-1'], [
    { id: 'event-a', base_id: 'base-1', observed_at: '2026-12-26T11:00:00Z', created_at: '2026-12-26T11:00:02Z', battery_percent: 50 },
    { id: 'event-b', base_id: 'base-1', observed_at: '2026-12-26T11:00:00Z', created_at: '2026-12-26T11:00:01Z', battery_percent: 60 },
  ]);
  assert.equal(bases[0].status_data.battery_percent, 60);
});

test('null observed timestamps use created time only when no observed telemetry exists', async () => {
  const observed = await overviewBases(['base-observed'], [
    { id: 'valid', base_id: 'base-observed', observed_at: '2026-12-26T09:00:00Z', created_at: '2026-12-26T09:00:01Z', battery_percent: 70 },
    { id: 'late-upload', base_id: 'base-observed', observed_at: null, created_at: '2026-12-26T12:00:00Z', battery_percent: 99 },
  ]);
  assert.equal(observed[0].status_data.battery_percent, 70);

  const legacy = await overviewBases(['base-legacy'], [
    { id: 'legacy-a', base_id: 'base-legacy', observed_at: null, created_at: '2026-12-26T10:00:00Z', battery_percent: 30 },
    { id: 'legacy-b', base_id: 'base-legacy', observed_at: null, created_at: '2026-12-26T11:00:00Z', battery_percent: 35 },
  ]);
  assert.equal(legacy[0].status_data.battery_percent, 35);
});

test('registered Base without telemetry is omitted rather than assigned another Base status', async () => {
  const bases = await overviewBases(['configured', 'reporting'], [
    { id: 'status-1', base_id: 'reporting', observed_at: '2026-12-26T11:00:00Z', created_at: '2026-12-26T11:00:01Z', battery_percent: 82 },
  ]);
  assert.deepEqual(bases.map((base) => base.base_id), ['reporting']);
});

test('a high-volume Base cannot exhaust a global window and hide another Base', async () => {
  const records = Array.from({ length: 1100 }, (_, index) => ({
    id: `busy-${String(index).padStart(4, '0')}`,
    base_id: 'busy',
    observed_at: new Date(Date.parse('2026-12-26T00:00:00Z') + index * 1000).toISOString(),
    created_at: new Date(Date.parse('2026-12-26T00:00:00Z') + index * 1000).toISOString(),
    battery_percent: index % 100,
  }));
  records.push({ id: 'quiet-latest', base_id: 'quiet', observed_at: '2026-12-25T00:00:00Z', created_at: '2026-12-26T13:00:00Z', battery_percent: 91 });
  const bases = await overviewBases(['busy', 'quiet'], records);
  assert.deepEqual(Object.fromEntries(bases.map((base) => [base.base_id, base.status_data.battery_percent])), {
    busy: 99,
    quiet: 91,
  });
});

test('dedicated baseline endpoint returns a valid empty state', async () => {
  const res = response();
  await activityBaselineService.getAnimalBaseline(
    { params: { animalId: 'animal-1' } },
    res,
    { db: { from: () => query(null) } },
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.animal_id, 'animal-1');
  assert.equal(res.body.activity_baseline, null);
  assert.equal(res.body.activity_interpretation.state, 'unavailable');
});
