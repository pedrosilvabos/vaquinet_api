import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_OPASTOR_URL ??= 'https://unit-test.invalid';
process.env.SUPABASE_OPASTOR_KEY ??= 'unit-test-anon-key';
process.env.SUPABASE_OPASTOR_SERVICE_ROLE_KEY ??= 'unit-test-service-role-key';
process.env.SUPABASE_TRAILS_URL ??= 'https://unit-test-trails.invalid';
process.env.SUPABASE_TRAILS_KEY ??= 'unit-test-trails-key';
const {
  createRequireUserSession,
  createRequireFarmMembership,
  createRequireFarmAdmin,
  createRequireBaseFarmMembership,
  createRequireAnimalFarmMembership,
} = await import('../middleware/userAuth.js');

function resHarness() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

function sessionToken(authTime) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'test' })}.${encode({ auth_time: authTime })}.signature`;
}

test('user session rejects missing and invalid sessions and attaches verified identity', async () => {
  const validToken = sessionToken(1_750_000_000);
  const authClient = { auth: { async getUser(token) {
    return token === validToken
      ? { data: { user: { id: 'user-1' } }, error: null }
      : { data: { user: null }, error: { message: 'invalid' } };
  } } };
  const middleware = createRequireUserSession({ authClient, now: () => 1_750_000_100_000 });
  let nextCalled = false;
  const missing = resHarness();
  await middleware({ headers: {} }, missing, () => { nextCalled = true; });
  assert.equal(missing.statusCode, 401);
  const invalid = resHarness();
  await middleware({ headers: { authorization: 'Bearer invalid' } }, invalid, () => { nextCalled = true; });
  assert.equal(invalid.statusCode, 401);
  const accepted = resHarness();
  const req = { headers: { authorization: `Bearer ${validToken}` } };
  await middleware(req, accepted, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.deepEqual(req.user, { id: 'user-1' });
});

test('a Supabase-verified session without optional auth_time is not falsely expired', async () => {
  const tokenWithoutAuthTime = `${Buffer.from(JSON.stringify({ alg: 'test' })).toString('base64url')}.${Buffer.from(JSON.stringify({ exp: 1_800_000_000, session_id: 'session-1' })).toString('base64url')}.signature`;
  const middleware = createRequireUserSession({
    authClient: { auth: { async getUser(token) {
      assert.equal(token, tokenWithoutAuthTime);
      return { data: { user: { id: 'user-1' } }, error: null };
    } } },
    now: () => 1_790_000_000_000,
  });
  const response = resHarness();
  let nextCalled = false;
  await middleware(
    { headers: { authorization: `Bearer ${tokenWithoutAuthTime}` } },
    response,
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, true);
  assert.equal(response.statusCode, 200);
});

test('user session expires 30 days after auth_time even with a refreshed access token', async () => {
  const oldAuthTime = 1_750_000_000;
  const refreshedAccessToken = sessionToken(oldAuthTime);
  const middleware = createRequireUserSession({
    authClient: { auth: { async getUser() {
      return { data: { user: { id: 'user-1' } }, error: null };
    } } },
    now: () => (oldAuthTime + 30 * 24 * 60 * 60) * 1000,
  });
  const response = resHarness();
  let nextCalled = false;
  await middleware(
    { headers: { authorization: `Bearer ${refreshedAccessToken}` } },
    response,
    () => { nextCalled = true; },
  );
  assert.equal(response.statusCode, 401);
  assert.deepEqual(response.body, { error: 'user_session_expired' });
  assert.equal(nextCalled, false);
});

test('farm membership permits only an exact user/farm pair', async () => {
  let nextCalled = false;
  const getDb = () => ({ from(table) {
    assert.equal(table, 'farm_memberships');
    return { select: () => ({ eq: (key, value) => ({ eq: (nextKey, nextValue) => ({ maybeSingle: async () =>
      key === 'user_id' && value === 'user-1' && nextKey === 'farm_id' && nextValue === 'farm-1'
        ? { data: { farm_id: 'farm-1' }, error: null } : { data: null, error: null } }) }) }) };
  } });
  const middleware = createRequireFarmMembership({ getDb });
  const allowedReq = { user: { id: 'user-1' }, params: { farmId: 'farm-1' }, query: {} };
  const allowed = resHarness();
  await middleware(allowedReq, allowed, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(allowedReq.authorizedFarmId, 'farm-1');
  const denied = resHarness();
  nextCalled = false;
  await middleware({ user: { id: 'user-1' }, params: { farmId: 'farm-2' }, query: {} }, denied, () => { nextCalled = true; });
  assert.equal(denied.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('farm mutations require an explicit farm_admin membership role', async () => {
  const middleware = createRequireFarmAdmin({ getDb: () => ({ from() {
    let filters = {};
    return { select() { return this; }, eq(key, value) { filters[key] = value; return this; },
      async maybeSingle() {
        return { data: filters.user_id === 'admin-1' ? { role: 'farm_admin' } : { role: 'member' }, error: null };
      } };
  } }) });
  let nextCalled = false;
  const admin = resHarness();
  await middleware({ user: { id: 'admin-1' }, authorizedFarmId: 'farm-1' }, admin, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  nextCalled = false;
  const member = resHarness();
  await middleware({ user: { id: 'member-1' }, authorizedFarmId: 'farm-1' }, member, () => { nextCalled = true; });
  assert.equal(member.statusCode, 403);
  assert.deepEqual(member.body, { error: 'farm_admin_required' });
  assert.equal(nextCalled, false);
});

test('Base farm authorization resolves Base ownership before membership', async () => {
  const middleware = createRequireBaseFarmMembership({ getDb: () => ({ from(table) {
    let filters = {};
    const query = {
      select() { return this; },
      eq(key, value) { filters[key] = value; return this; },
      async maybeSingle() {
        if (table === 'bases') return { data: filters.id === 'base-1' ? { farm_id: 'farm-1' } : { farm_id: 'farm-2' }, error: null };
        return { data: filters.farm_id === 'farm-1' ? { farm_id: filters.farm_id } : null, error: null };
      },
    };
    return query;
  } }) });
  const allowedReq = { user: { id: 'user-1' }, params: { baseId: 'base-1' } };
  let nextCalled = false;
  await middleware(allowedReq, resHarness(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(allowedReq.authorizedFarmId, 'farm-1');
  const denied = resHarness();
  nextCalled = false;
  await middleware({ user: { id: 'user-1' }, params: { baseId: 'base-2' } }, denied, () => { nextCalled = true; });
  assert.equal(denied.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('animal authorization resolves the active node assignment and fails closed', async () => {
  const assignments = new Map([
    ['node-1', { animal_id: 'animal-1', node_id: 'node-1', farm_id: 'farm-1' }],
    ['node-2', { animal_id: 'animal-2', node_id: 'node-2', farm_id: 'farm-2' }],
  ]);
  const middleware = createRequireAnimalFarmMembership({
    getDb: () => ({ from(table) {
      let filters = {};
      return {
        select() { return this; },
        eq(key, value) { filters[key] = value; return this; },
        is(key, value) { filters[key] = value; return this; },
        async maybeSingle() {
          if (table === 'animal_node_assignments') {
            assert.equal(filters.unassigned_at, null);
            return { data: assignments.get(filters.node_id) ?? null, error: null };
          }
          assert.equal(table, 'farm_memberships');
          const farmId = filters.farm_id;
          return {
            data: filters.user_id === 'user-1' && farmId === 'farm-1'
              ? { farm_id: farmId }
              : null,
            error: null,
          };
        },
      };
    } }),
  });

  let nextCalled = false;
  const allowed = resHarness();
  const allowedReq = { user: { id: 'user-1' }, params: { nodeId: 'node-1' }, query: {} };
  await middleware(allowedReq, allowed, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(allowedReq.authorizedFarmId, 'farm-1');
  assert.equal(allowedReq.authorizedAnimalId, 'animal-1');

  nextCalled = false;
  const denied = resHarness();
  await middleware({
    user: { id: 'user-1' },
    params: { nodeId: 'node-2' },
    query: { farm_id: 'farm-1' },
  }, denied, () => { nextCalled = true; });
  assert.equal(denied.statusCode, 403);
  assert.equal(nextCalled, false);

  const missing = resHarness();
  await middleware({ user: { id: 'user-1' }, params: { nodeId: 'unknown-node' } }, missing, () => {});
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(missing.body, { error: 'animal_not_found' });
});
