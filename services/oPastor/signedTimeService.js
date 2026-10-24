import crypto from 'node:crypto';

export const SIGNED_TIME_PROTOCOL = Object.freeze({
  magic: 'G4TM',
  version: 1,
  algorithm: 1,
  nonceBytes: 16,
  maxIntervalSeconds: 900,
  maxUncertaintySeconds: 300,
  maxPacketBytes: 512,
});

const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,16}$/;
const NONCE_PATTERN = /^[0-9a-f]{32}$/;
const MIN_EPOCH_SECONDS = 1_704_067_200; // 2024-01-01T00:00:00Z
const MAX_EPOCH_SECONDS = 4_102_444_800; // 2100-01-01T00:00:00Z

function failure(reason) {
  return { ok: false, reason };
}

function parseBoundedInteger(value, maximum) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed <= maximum ? parsed : null;
}

/**
 * Load deployment signing configuration without returning or logging private
 * key material. The JSON value is a map of key id to PEM private key.
 */
export function loadSignerConfig(env = process.env) {
  const activeKeyId = env.OPASTOR_TIME_ACTIVE_KEY_ID;
  const keysJson = env.OPASTOR_TIME_SIGNING_KEYS_JSON;
  const uncertaintySeconds = parseBoundedInteger(
    env.OPASTOR_TIME_UNCERTAINTY_SECONDS,
    SIGNED_TIME_PROTOCOL.maxUncertaintySeconds,
  );

  if (!KEY_ID_PATTERN.test(activeKeyId ?? '') || uncertaintySeconds === null) {
    return failure('invalid_configuration');
  }
  if (typeof keysJson !== 'string' || keysJson.length === 0 || keysJson.length > 65536) {
    return failure('invalid_configuration');
  }

  let rawKeys;
  try {
    rawKeys = JSON.parse(keysJson);
  } catch {
    return failure('invalid_configuration');
  }

  if (
    rawKeys === null ||
    Array.isArray(rawKeys) ||
    typeof rawKeys !== 'object'
  ) {
    return failure('invalid_configuration');
  }

  const entries = Object.entries(rawKeys);
  if (entries.length === 0 || entries.length > 16 || !Object.hasOwn(rawKeys, activeKeyId)) {
    return failure('invalid_configuration');
  }

  const keys = new Map();
  try {
    for (const [keyId, pem] of entries) {
      if (!KEY_ID_PATTERN.test(keyId) || typeof pem !== 'string' || pem.length > 8192) {
        return failure('invalid_configuration');
      }
      const privateKey = crypto.createPrivateKey({ key: pem, format: 'pem' });
      if (
        privateKey.asymmetricKeyType !== 'ec' ||
        privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
      ) {
        return failure('invalid_configuration');
      }
      keys.set(keyId, privateKey);
    }
  } catch {
    return failure('invalid_configuration');
  }

  return {
    ok: true,
    activeKeyId,
    uncertaintySeconds,
    keys,
  };
}

function u64(value) {
  if (typeof value !== 'bigint' || value < 0n || value > 0xffffffffffffffffn) {
    throw new RangeError('u64 out of range');
  }
  const output = Buffer.alloc(8);
  output.writeBigUInt64BE(value);
  return output;
}

/**
 * Build the exact bytes covered by the ECDSA signature. The G4TM magic is the
 * protocol domain separator and is included in the signed bytes.
 */
export function buildCanonicalAttestation({
  keyId,
  nonce,
  issuedAt,
  notBefore,
  notAfter,
  uncertaintySeconds,
  sequence,
}) {
  if (
    !KEY_ID_PATTERN.test(keyId ?? '') ||
    !Buffer.isBuffer(nonce) ||
    nonce.length !== SIGNED_TIME_PROTOCOL.nonceBytes ||
    !Number.isSafeInteger(uncertaintySeconds) ||
    uncertaintySeconds < 0 ||
    uncertaintySeconds > SIGNED_TIME_PROTOCOL.maxUncertaintySeconds
  ) {
    throw new TypeError('invalid attestation fields');
  }

  const iat = BigInt(issuedAt);
  const nb = BigInt(notBefore);
  const na = BigInt(notAfter);
  const seq = BigInt(sequence);
  if (na < nb || na - nb > BigInt(SIGNED_TIME_PROTOCOL.maxIntervalSeconds) || iat < nb || iat > na) {
    throw new RangeError('invalid attestation interval');
  }

  return Buffer.concat([
    Buffer.from(SIGNED_TIME_PROTOCOL.magic, 'ascii'),
    Buffer.from([SIGNED_TIME_PROTOCOL.version, SIGNED_TIME_PROTOCOL.algorithm, keyId.length]),
    Buffer.from(keyId, 'ascii'),
    Buffer.from([nonce.length]),
    nonce,
    u64(iat),
    u64(nb),
    u64(na),
    (() => {
      const value = Buffer.alloc(4);
      value.writeUInt32BE(uncertaintySeconds);
      return value;
    })(),
    u64(seq),
  ]);
}

export function encodeSignedTimePacket({ canonical, privateKey }) {
  if (!Buffer.isBuffer(canonical) || canonical.length > SIGNED_TIME_PROTOCOL.maxPacketBytes) {
    throw new RangeError('canonical packet is too large');
  }
  const signature = crypto.sign('sha256', canonical, privateKey);
  if (signature.length === 0 || signature.length > 128) {
    throw new RangeError('signature is out of bounds');
  }
  const packet = Buffer.concat([
    canonical,
    Buffer.from([(signature.length >>> 8) & 0xff, signature.length & 0xff]),
    signature,
  ]);
  if (packet.length > SIGNED_TIME_PROTOCOL.maxPacketBytes) {
    throw new RangeError('packet is too large');
  }
  return packet;
}

function errorResponse(res, status, code, headers = {}) {
  res.status(status).set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  }).json({ error: code });
}

export function createSignedTimeHandler({ env = process.env, now = () => Date.now() } = {}) {
  let lastSequence = 0n;

  return (req, res) => {
    if (req.method !== 'GET') {
      return errorResponse(res, 405, 'method_not_allowed', { Allow: 'GET' });
    }

    const nonceValue = req.query?.nonce;
    if (typeof nonceValue !== 'string' || !NONCE_PATTERN.test(nonceValue)) {
      return errorResponse(res, 400, 'invalid_nonce');
    }

    const signer = loadSignerConfig(env);
    if (!signer.ok) {
      return errorResponse(res, 503, 'signed_time_unavailable');
    }

    const rawNow = now();
    const nowMs = rawNow instanceof Date ? rawNow.getTime() : Number(rawNow);
    if (!Number.isSafeInteger(nowMs) || nowMs < MIN_EPOCH_SECONDS * 1000 || nowMs >= MAX_EPOCH_SECONDS * 1000) {
      return errorResponse(res, 503, 'time_unavailable');
    }

    const issuedAt = Math.floor(nowMs / 1000);
    const notBefore = issuedAt - 30;
    const notAfter = issuedAt + 300;
    const sequenceBase = BigInt(issuedAt) * 1_000_000n;
    lastSequence = lastSequence >= sequenceBase ? lastSequence + 1n : sequenceBase;

    try {
      const nonce = Buffer.from(nonceValue, 'hex');
      const canonical = buildCanonicalAttestation({
        keyId: signer.activeKeyId,
        nonce,
        issuedAt,
        notBefore,
        notAfter,
        uncertaintySeconds: signer.uncertaintySeconds,
        sequence: lastSequence,
      });
      const packet = encodeSignedTimePacket({
        canonical,
        privateKey: signer.keys.get(signer.activeKeyId),
      });

      const body = packet.toString('hex');
      res.statusCode = 200;
      res.set({
        'Content-Type': 'text/plain; charset=us-ascii',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': String(Buffer.byteLength(body, 'ascii')),
      });
      return res.end(body, 'ascii');
    } catch {
      return errorResponse(res, 503, 'signed_time_unavailable');
    }
  };
}
