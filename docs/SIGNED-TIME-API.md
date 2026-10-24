# oPastor signed-time API (Stage 1)

This document defines the offline-implemented application-layer time attestation. It is not a deployment record and does not authorize production key provisioning.

## Endpoint

`GET /opastor/time/v1?nonce=<32 lowercase hexadecimal characters>`

The nonce is exactly 16 caller-generated random bytes encoded as 32 lowercase hexadecimal characters. The endpoint accepts no request body. A valid response is `200 text/plain; charset=us-ascii`, `Cache-Control: no-store`, and a lowercase hexadecimal encoding of the binary `G4TM` packet. The response is bounded to 512 binary bytes.

Invalid nonce or method returns `400 {"error":"invalid_nonce"}` or `405 {"error":"method_not_allowed"}`. Missing, malformed, inactive, or invalid signing configuration and invalid server time return `503` with a generic error. Private-key details are never returned.

## Wire format and canonical signed bytes

The response packet is the existing Base-compatible format. All bytes through `sequence` are signed with ECDSA P-256/SHA-256; the final two-byte signature length and DER signature are not signed.

```text
ASCII "G4TM"                         4 bytes  domain separator
version                              u8       1
algorithm                            u8       1 = ECDSA P-256/SHA-256
key_id_length                        u8       1..16
key_id                               bytes    [A-Za-z0-9._-]
nonce_length                         u8       16
nonce                                bytes    caller challenge
issued_at                            u64 BE   UTC seconds
not_before                           u64 BE   UTC seconds
not_after                            u64 BE   UTC seconds
uncertainty_seconds                  u32 BE   configured bound, 0..300
sequence                             u64 BE   process-local monotonic value
signature_length                     u16 BE   DER length, 1..128
signature                            bytes    ECDSA DER signature
```

The `G4TM` prefix is deliberate domain separation and is included in the signed bytes. The current Base prototype additionally requires `key_id == "g4"`; therefore the active production key should remain `g4` until Stage 2 adds verified key-ID rotation support. The API permits an overlap map of other IDs so rotation can be staged without changing the packet format.

For the fixed vector (`key_id=time-test-a`, nonce `00112233445566778899aabbccddeeff`, `issued_at=1792600000`, `not_before=1792599970`, `not_after=1792600300`, uncertainty `60`, sequence `7`), the exact canonical bytes are:

```text
4734544d01010b74696d652d746573742d611000112233445566778899aabbccddeeff000000006ad8e7c0000000006ad8e7a2000000006ad8e8ec0000003c0000000000000007
```

ECDSA signatures are intentionally not byte-fixed because nonce generation in a standard ECDSA implementation is randomized. Independent verifiers must verify the DER signature over the canonical bytes.

## Signer configuration

The service requires all of the following environment variables and fails closed when any are absent or malformed:

- `OPASTOR_TIME_ACTIVE_KEY_ID`: active ID, normally `g4` for the current Base verifier.
- `OPASTOR_TIME_SIGNING_KEYS_JSON`: JSON object mapping key IDs to PEM P-256 private keys.
- `OPASTOR_TIME_UNCERTAINTY_SECONDS`: decimal integer `0..300`, supplied by the deployment's documented clock-quality assessment.

The private-key JSON must be provided by the deployment secret mechanism; it must not be committed, logged, placed in a test fixture, or copied into firmware. The service checks every configured key is an EC `prime256v1` key and that the active ID exists. Test keys are generated in memory by the test suite only.

### Rotation

1. Provision a new key under a new ID and retain the current active key during overlap.
2. Verify the new public key through the Stage 2 owner-controlled trust-anchor process.
3. Change `OPASTOR_TIME_ACTIVE_KEY_ID` to the new ID only when the Base accepts that ID; with today's prototype, keep the active ID `g4` until the Base rotation change is independently reviewed.
4. Retire the old ID only after all clients have migrated and the owner records revocation/disposition.

The API map supports overlap, but this implementation does not claim durable replay protection across service restarts: the nonce is the primary freshness challenge and `sequence` is process-local evidence for the current Base contract. Stage 2 must reject reused nonces, stale intervals, excessive response age, invalid signatures, unknown IDs, and rollback according to its persistent policy.

## Time and transport boundary

The server signs a UTC point with a 30-second past allowance, a five-minute validity interval, and the configured uncertainty value. This describes the server process's clock at response generation; it does not establish an independently measured accuracy guarantee. Deployment must monitor clock health and fail closed if its time source is not acceptable.

Before the ESP32 trusts wall-clock time, Stage 2 still needs an authenticated bootstrap transport identity. A normal public-CA TLS check cannot rely on the just-acquired clock. The Base must use its separately reviewed known-key/bootstrap policy (or another owner-approved equivalent) to authenticate this endpoint, then use the signed nonce-bound response to set the trusted clock, and only then use ordinary final CA/hostname/date TLS. This API implementation does not deploy a certificate, create a production trust anchor, or make diagnostic UTC authenticated.
