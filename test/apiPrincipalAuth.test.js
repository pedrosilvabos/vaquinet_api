import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_OPASTOR_URL ??= 'https://unit-test.invalid';
process.env.SUPABASE_OPASTOR_KEY ??= 'unit-test-anon-key';
process.env.SUPABASE_OPASTOR_SERVICE_ROLE_KEY ??= 'unit-test-service-role-key';
process.env.SUPABASE_TRAILS_URL ??= 'https://unit-test-trails.invalid';
process.env.SUPABASE_TRAILS_KEY ??= 'unit-test-trails-key';

const {
  createRequireApiScope,
  createRequireDeviceBaseAccess,
  createRequireDeviceNodeAccess,
  createRequireDeviceTelemetryAccess,
} = await import('../middleware/auth.js');

function response() {
  return { statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}

function dbFor({ scopes = [], bases = [], registry = [] } = {}) {
  return { from(table) {
    const filters = {};
    let inBaseIds = null;
    const query = {
      select() { return this; },
      eq(key, value) { filters[key] = value; return this; },
      in(key, value) { if (key === 'base_id') inBaseIds = value; return this; },
      limit() { return this; },
      async maybeSingle() {
        if (table === 'api_token_scopes') return { data: scopes.some((row) => row.api_token_id === filters.api_token_id && row.scope === filters.scope) ? { scope: filters.scope } : null, error: null };
        if (table === 'api_token_base_access') return { data: bases.some((row) => row.api_token_id === filters.api_token_id && row.base_id === filters.base_id) ? { base_id: filters.base_id } : null, error: null };
        return { data: null, error: null };
      },
      async then(resolve) {
        if (table === 'api_token_base_access') return resolve({ data: bases.filter((row) => row.api_token_id === filters.api_token_id && (!inBaseIds || inBaseIds.includes(row.base_id))), error: null });
        if (table === 'base_collar_registry') return resolve({ data: registry.filter((row) => row.cow_id === filters.cow_id && row.active === filters.active && inBaseIds.includes(row.base_id)), error: null });
        return resolve({ data: [], error: null });
      },
    };
    return query;
  } };
}

test('administrative API scope is separate from bearer-token validity', async () => {
  const middleware = createRequireApiScope({ getDb: () => dbFor({ scopes: [{ api_token_id: 'token-1', scope: 'nodes:write' }] }) })('nodes:write');
  const req = { tokenInfo: { id: 'token-1' } };
  let nextCalled = false;
  await middleware(req, response(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  const denied = response();
  await createRequireApiScope({ getDb: () => dbFor() })('nodes:write')(req, denied, () => assert.fail('must deny'));
  assert.equal(denied.statusCode, 403);
});

test('device Base access requires an exact token/Base mapping', async () => {
  const middleware = createRequireDeviceBaseAccess({ getDb: () => dbFor({ bases: [{ api_token_id: 'token-1', base_id: 'base-a' }] }) });
  const denied = response();
  await middleware({ tokenInfo: { id: 'token-1' }, params: { baseId: 'base-b' }, body: {} }, denied, () => assert.fail('must deny'));
  assert.equal(denied.statusCode, 403);

  let nextCalled = false;
  await middleware({ tokenInfo: { id: 'token-1' }, params: { baseId: 'base-a' }, body: {} }, response(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test('device node access requires an active registry assignment to an authorized Base', async () => {
  const middleware = createRequireDeviceNodeAccess({ getDb: () => dbFor({
    bases: [{ api_token_id: 'token-1', base_id: 'base-a' }],
    registry: [{ cow_id: 'cow-a', base_id: 'base-a', active: true }],
  }) });
  const denied = response();
  await middleware({ tokenInfo: { id: 'token-1' }, params: { id: 'cow-b' } }, denied, () => assert.fail('must deny'));
  assert.equal(denied.statusCode, 403);
});

test('telemetry batches reject missing Base identity and cross-Base records', async () => {
  const middleware = createRequireDeviceTelemetryAccess({ getDb: () => dbFor({ bases: [{ api_token_id: 'token-1', base_id: 'base-a' }] }) });
  const missing = response();
  await middleware({ tokenInfo: { id: 'token-1' }, path: '/telemetry/batch', body: { data: [{ node_id: 'cow-a' }] } }, missing, () => assert.fail('must deny'));
  assert.equal(missing.statusCode, 400);

  const crossBase = response();
  await middleware({ tokenInfo: { id: 'token-1' }, path: '/telemetry/v1', body: { event: { base_id: 'base-b' } } }, crossBase, () => assert.fail('must deny'));
  assert.equal(crossBase.statusCode, 403);
});
