import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.SUPABASE_OPASTOR_URL ??= 'https://unit-test.invalid';
process.env.SUPABASE_OPASTOR_KEY ??= 'unit-test-anon-key';
process.env.SUPABASE_OPASTOR_SERVICE_ROLE_KEY ??= 'unit-test-service-role-key';
process.env.SUPABASE_TRAILS_URL ??= 'https://unit-test-trails.invalid';
process.env.SUPABASE_TRAILS_KEY ??= 'unit-test-trails-key';

const { createRequireUserSession, createRequireAnimalFarmMembership } =
  await import('../middleware/userAuth.js');
const { createUserAnimalRouter } = await import('../routes/userAnimalRoutes.js');

function nodeReply(req, res) {
  return res.json({ nodeId: req.params.id });
}

test('all farmer animal read routes require a verified session and assigned-farm membership', async (t) => {
  const sessionMiddleware = createRequireUserSession({
    authClient: {
      auth: {
        async getUser(token) {
          return token === 'valid-session'
            ? { data: { user: { id: 'user-1' } }, error: null }
            : { data: { user: null }, error: { message: 'invalid' } };
        },
      },
    },
  });

  const assignments = new Map([
    ['node-1', { animal_id: 'animal-1', node_id: 'node-1', farm_id: 'farm-1' }],
    ['node-2', { animal_id: 'animal-2', node_id: 'node-2', farm_id: 'farm-2' }],
  ]);
  const animalMembershipMiddleware = createRequireAnimalFarmMembership({
    getDb: () => ({ from(table) {
      let filters = {};
      return {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        is(key, value) { filters[key] = value; return this; },
        async maybeSingle() {
          if (table === 'animal_node_assignments') {
            return { data: assignments.get(filters.node_id) ?? null, error: null };
          }
          return {
            data: filters.user_id === 'user-1' && filters.farm_id === 'farm-1'
              ? { farm_id: filters.farm_id }
              : null,
            error: null,
          };
        },
      };
    } }),
  });

  const app = express();
  app.use('/user/animals', createUserAnimalRouter({
    sessionMiddleware,
    animalMembershipMiddleware,
    services: {
      nodeService: {
        getNodeById: nodeReply,
        getLatestNodeEventById: nodeReply,
        getNodeEventsById: nodeReply,
        getNodeActivityById: nodeReply,
        getNodeMovementTimelineById: nodeReply,
        getNodeBatteryTimelineById: nodeReply,
        getNodeAnomalyEvidenceById: nodeReply,
      },
      gpsConfigService: { getNodeGpsConfig: nodeReply },
    },
  }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const suffixes = [
    '', '/latest', '/events', '/activity?limit=1', '/movement-timeline?range=1h',
    '/battery-timeline?range=6h', '/gps-config', '/location/latest',
    '/area-status', '/coverage', '/anomaly-evidence',
    '/activity-baseline', '/calibration/accelerometer/diagnostics', '/behavior-observations',
    '/behavior-observations/active',
  ];
  for (const suffix of suffixes) {
    const response = await fetch(`${origin}/user/animals/node-1${suffix}`);
    assert.equal(response.status, 401, `missing session must be rejected for ${suffix}`);
  }

  const valid = await fetch(`${origin}/user/animals/node-1/activity`, {
    headers: { authorization: 'Bearer valid-session' },
  });
  assert.equal(valid.status, 200);
  assert.deepEqual(await valid.json(), { nodeId: 'node-1' });

  const crossFarm = await fetch(`${origin}/user/animals/node-2/battery-timeline?farm_id=farm-1`, {
    headers: { authorization: 'Bearer valid-session' },
  });
  assert.equal(crossFarm.status, 403);
  assert.deepEqual(await crossFarm.json(), { error: 'farm_access_denied' });

  const invalid = await fetch(`${origin}/user/animals/no-such-node`, {
    headers: { authorization: 'Bearer valid-session' },
  });
  assert.equal(invalid.status, 404);
  assert.deepEqual(await invalid.json(), { error: 'animal_not_found' });
});
