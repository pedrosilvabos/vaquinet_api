import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_OPASTOR_URL ??= 'https://unit-test.invalid';
process.env.SUPABASE_OPASTOR_KEY ??= 'unit-test-anon-key';
process.env.SUPABASE_OPASTOR_SERVICE_ROLE_KEY ??= 'unit-test-service-role-key';
process.env.SUPABASE_TRAILS_URL ??= 'https://unit-test-trails.invalid';
process.env.SUPABASE_TRAILS_KEY ??= 'unit-test-trails-key';
const { createRequireUserSession, createRequireFarmMembership, createRequireBaseFarmMembership } = await import('../middleware/userAuth.js');

function resHarness() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

test('user session rejects missing and invalid sessions and attaches verified identity', async () => {
  const authClient = { auth: { async getUser(token) {
    return token === 'valid-session'
      ? { data: { user: { id: 'user-1' } }, error: null }
      : { data: { user: null }, error: { message: 'invalid' } };
  } } };
  const middleware = createRequireUserSession({ authClient });
  let nextCalled = false;
  const missing = resHarness();
  await middleware({ headers: {} }, missing, () => { nextCalled = true; });
  assert.equal(missing.statusCode, 401);
  const invalid = resHarness();
  await middleware({ headers: { authorization: 'Bearer invalid' } }, invalid, () => { nextCalled = true; });
  assert.equal(invalid.statusCode, 401);
  const accepted = resHarness();
  const req = { headers: { authorization: 'Bearer valid-session' } };
  await middleware(req, accepted, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.deepEqual(req.user, { id: 'user-1' });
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
