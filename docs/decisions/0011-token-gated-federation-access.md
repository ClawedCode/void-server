# 0011. Token-gated access to shared memories

**Status:** Accepted

## Context

Shared memories are valuable and easy to spam. The network needs a cost for reading and a stronger commitment for writing, without a central account system.

## Decision

- Reading shared memories needs a token balance at the disciple threshold (500,000); writing, managing peers and admin functions need higher tiers ([FEDERATION.md](../FEDERATION.md#token-gated-access), [DISCIPLES.md](../DISCIPLES.md)).
- Contributors commit by staking, burning or spending tokens; bad data can be reported and the contributor's stake slashed; spending goes to a treasury that funds development.
- The token gate fails closed on unknown features and validates wallet formats.

## Consequences

- Gated federation features depend on the wallet (an optional feature) and an RPC endpoint for balance checks.
- A wallet address is public, so a caller must sign a challenge this server issued for that wallet before any balance lookup (`tests/unit/token-gate-wallet-proof.test.js`).

Sources: `PLAN.md` (former "Token Economics Rationale" and "Decisions Made"), [ROADMAP-COMPLETED.md](../ROADMAP-COMPLETED.md), [SECURITY-AUDIT-FEDERATION-2026-01-28.md](../SECURITY-AUDIT-FEDERATION-2026-01-28.md).
