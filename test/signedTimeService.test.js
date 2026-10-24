import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import {
  buildCanonicalAttestation,
  createSignedTimeHandler,
  createSignedTimeHandler as createHandler,
  loadSignerConfig,
} from '../services/oPastor/signedTimeService.js';
import { createTimeRouter } from '../routes/oPastor/timeRoutes.js';

const FIXED_NOW_MS = 1_792_600_000_000;
const FIXED_NONCE = '00112233445566778899aabbccddeeff';

function keyPair() {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
}

function pem(privateKey) {
  return privateKey.export({ type: 'pkcs8', format: 'pem' });
}

function envFor(keys, activeKeyId = 'g4') {
  return {
    OPASTOR_TIME_ACTIVE_KEY_ID: activeKeyId,
    OPASTOR_TIME_SIGNING_KEYS_JSON: JSON.stringify(
      Object.fromEntries(Object.entries(keys).map(([id, key]) => [id, pem(key)])),
    ),
    OPASTOR_TIME_UNCERTAINTY_SECONDS: '60',
  };
}

function parsePacket(hex) {
  const packet = Buffer.from(hex, 'hex');
  assert.equal(packet.subarray(0, 4).toString('ascii'), 'G4TM');
  let p = 4;
  const version = packet[p++];
  const algorithm = packet[p++];
  const keyLength = packet[p++];
  const keyId = packet.subarray(p, p + keyLength).toString('ascii');
  p += keyLength;
  const nonceLength = packet[p++];
  const nonce = packet.subarray(p, p + nonceLength);
  p += nonceLength;
  const issuedAt = Number(packet.readBigUInt64BE(p));
  p += 8;
  const notBefore = Number(packet.readBigUInt64BE(p));
  p += 8;
  const notAfter = Number(packet.readBigUInt64BE(p));
  p += 8;
  const uncertaintySeconds = packet.readUInt32BE(p);
  p += 4;
  const sequence = packet.readBigUInt64BE(p);
  p += 8;
  const signedBytes = packet.subarray(0, p);
  const signatureLength = packet.readUInt16BE(p);
  p += 2;
  const signature = packet.subarray(p, p + signatureLength);
  assert.equal(p + signature.length, packet.length);
  return {
    packet,
    version,
    algorithm,
    keyId,
    nonce,
    issuedAt,
    notBefore,
    notAfter,
    uncertaintySeconds,
    sequence,
    signedBytes,
    signature,
  };
}

function request(server, method, path) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request({
      host: '127.0.0.1',
      port: address.port,
      method,
      path,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function withServer(handler, callback) {
  const app = express();
  app.all('/opastor/time/v1', handler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await callback(server);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('canonical bytes are byte-exact and independently verifiable', () => {
  const canonical = buildCanonicalAttestation({
    keyId: 'time-test-a',
    nonce: Buffer.from(FIXED_NONCE, 'hex'),
    issuedAt: 1_792_600_000,
    notBefore: 1_792_599_970,
    notAfter: 1_792_600_300,
    uncertaintySeconds: 60,
    sequence: 7n,
  });
  assert.equal(
    canonical.toString('hex'),
    '4734544d01010b74696d652d746573742d611000112233445566778899aabbccddeeff000000006ad8e7c0000000006ad8e7a2000000006ad8e8ec0000003c0000000000000007',
  );

  const pair = keyPair();
  const signature = crypto.sign('sha256', canonical, pair.privateKey);
  assert.equal(crypto.verify('sha256', canonical, pair.publicKey, signature), true);
  const tampered = Buffer.from(canonical);
  tampered[15] ^= 1;
  assert.equal(crypto.verify('sha256', tampered, pair.publicKey, signature), false);
});

test('signed-time response binds nonce and signed fields to the active P-256 key', async () => {
  const pair = keyPair();
  const env = envFor({ g4: pair.privateKey });
  const handler = createSignedTimeHandler({ env, now: () => FIXED_NOW_MS });

  await withServer(handler, async (server) => {
    const response = await request(server, 'GET', `/opastor/time/v1?nonce=${FIXED_NONCE}`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'text/plain; charset=us-ascii');
    assert.equal(response.headers['cache-control'], 'no-store');

    const parsed = parsePacket(response.body);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.algorithm, 1);
    assert.equal(parsed.keyId, 'g4');
    assert.deepEqual(parsed.nonce, Buffer.from(FIXED_NONCE, 'hex'));
    assert.equal(parsed.issuedAt, 1_792_600_000);
    assert.equal(parsed.notBefore, parsed.issuedAt - 30);
    assert.equal(parsed.notAfter, parsed.issuedAt + 300);
    assert.equal(parsed.uncertaintySeconds, 60);
    assert.equal(crypto.verify('sha256', parsed.signedBytes, pair.publicKey, parsed.signature), true);

    const tampered = Buffer.from(parsed.signedBytes);
    tampered[tampered.length - 1] ^= 1;
    assert.equal(crypto.verify('sha256', tampered, pair.publicKey, parsed.signature), false);
    assert.notEqual(response.body.includes(pem(pair.privateKey)), true);
  });
});

test('invalid nonce, method and configuration fail closed', async () => {
  const pair = keyPair();
  const env = envFor({ g4: pair.privateKey });
  const handler = createHandler({ env, now: () => FIXED_NOW_MS });

  await withServer(handler, async (server) => {
    for (const nonce of ['', 'ABCDEF0123456789ABCDEF0123456789', 'xyz', '0011']) {
      const result = await request(server, 'GET', `/opastor/time/v1?nonce=${nonce}`);
      assert.equal(result.statusCode, 400);
      assert.equal(result.body, '{"error":"invalid_nonce"}');
    }
    const method = await request(server, 'POST', `/opastor/time/v1?nonce=${FIXED_NONCE}`);
    assert.equal(method.statusCode, 405);
    assert.equal(method.headers.allow, 'GET');
  });

  const missing = await new Promise(async (resolve, reject) => {
    try {
      await withServer(createHandler({ env: {}, now: () => FIXED_NOW_MS }), async (server) => {
        resolve(await request(server, 'GET', `/opastor/time/v1?nonce=${FIXED_NONCE}`));
      });
    } catch (error) {
      reject(error);
    }
  });
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.body, '{"error":"signed_time_unavailable"}');
});

test('malformed, wrong-curve, and stale-time signer inputs are rejected', async () => {
  const pair = keyPair();
  const malformed = {
    ...envFor({ g4: pair.privateKey }),
    OPASTOR_TIME_SIGNING_KEYS_JSON: '{not-json',
  };
  assert.equal(loadSignerConfig(malformed).ok, false);

  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.equal(loadSignerConfig(envFor({ g4: rsa.privateKey })).ok, false);

  const excessiveUncertainty = {
    ...envFor({ g4: pair.privateKey }),
    OPASTOR_TIME_UNCERTAINTY_SECONDS: '301',
  };
  assert.equal(loadSignerConfig(excessiveUncertainty).ok, false);

  await withServer(
    createSignedTimeHandler({ env: envFor({ g4: pair.privateKey }), now: () => 1_600_000_000_000 }),
    async (server) => {
      const response = await request(server, 'GET', `/opastor/time/v1?nonce=${FIXED_NONCE}`);
      assert.equal(response.statusCode, 503);
      assert.equal(response.body, '{"error":"time_unavailable"}');
    },
  );
});

test('key rotation keeps overlap available but emits only the configured active key', async () => {
  const oldPair = keyPair();
  const newPair = keyPair();
  const env = envFor({ old: oldPair.privateKey, g4: newPair.privateKey }, 'g4');
  assert.equal(loadSignerConfig(env).ok, true);
  const handler = createSignedTimeHandler({ env, now: () => FIXED_NOW_MS });

  await withServer(handler, async (server) => {
    const response = await request(server, 'GET', `/opastor/time/v1?nonce=${FIXED_NONCE}`);
    assert.equal(response.statusCode, 200);
    assert.equal(parsePacket(response.body).keyId, 'g4');
  });

  const revokedActive = envFor({ old: oldPair.privateKey }, 'g4');
  assert.equal(loadSignerConfig(revokedActive).ok, false);
});

test('the mounted route is available through the oPastor router on loopback', async () => {
  const pair = keyPair();
  const app = express();
  app.use('/opastor', createTimeRouter({ env: envFor({ g4: pair.privateKey }), now: () => FIXED_NOW_MS }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await request(server, 'GET', `/opastor/time/v1?nonce=${FIXED_NONCE}`);
    assert.equal(response.statusCode, 200);
    assert.equal(parsePacket(response.body).keyId, 'g4');
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
