import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBaseReceivedAt } from '../services/oPastor/baseReceivedAt.js';

test('missing, explicit null, and trusted timestamps remain distinct', () => {
  assert.deepEqual(extractBaseReceivedAt({ motion_score: 1 }, 0), {
    ok: true, state: 'legacy', value: null, eventData: { motion_score: 1 },
  });
  assert.deepEqual(extractBaseReceivedAt({ base_received_at: null }, 0), {
    ok: true, state: 'unavailable', value: null, eventData: {},
  });
  assert.deepEqual(extractBaseReceivedAt({ base_received_at: '2027-01-01T10:00:00.123Z' }, Date.parse('2027-01-01T10:00:00Z')),
    { ok: true, state: 'recorded', value: '2027-01-01T10:00:00.123Z', eventData: {} });
});

test('upload age is unbounded while malformed and far-future values are rejected', () => {
  assert.equal(extractBaseReceivedAt({ base_received_at: '2000-01-01T00:00:00Z' }, Date.parse('2027-01-01T00:00:00Z')).ok, true);
  for (const value of ['bad', '2027-01-01', '2027-02-30T00:00:00Z', 123]) {
    assert.equal(extractBaseReceivedAt({ base_received_at: value }, Date.parse('2027-01-01T00:00:00Z')).ok, false);
  }
  assert.equal(extractBaseReceivedAt({ base_received_at: '2027-01-01T00:05:00.001Z' }, Date.parse('2027-01-01T00:00:00Z')).ok, false);
});
