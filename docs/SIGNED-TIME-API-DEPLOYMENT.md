# Signed-time deployment checklist (operator handoff)

This is a preparation checklist only. Do not place a real signing key in the repository or run a deployment as part of the Stage 1 implementation.

1. Generate or receive a production P-256 signing key through the approved secret-custody process.
2. Record the public SPKI fingerprint and key ID in the owner-controlled Stage 2 trust-anchor record. Never record the private key in Git, logs, tickets, firmware or chat.
3. Set `OPASTOR_TIME_ACTIVE_KEY_ID`, `OPASTOR_TIME_SIGNING_KEYS_JSON`, and `OPASTOR_TIME_UNCERTAINTY_SECONDS` in the deployment secret/configuration system.
4. Confirm the service starts with the configuration and that an absent/malformed configuration produces `503 signed_time_unavailable`; it must never fall back to a lab key or unsigned time.
5. Keep the active ID `g4` until the Base verifier supports the planned rotation IDs. Use overlap before retirement and record old-key revocation/disposition.
6. Have Stage 2 perform a bounded nonce-bound request over the approved pre-clock TLS trust path, verify the packet and freshness, promote time only after acceptance, and then exercise ordinary CA/hostname/date TLS.

The deployed service's host clock, CDN/Render certificate identity, cold-boot trust, signed-time freshness, and physical Base behavior remain separately qualified items.
