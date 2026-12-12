# 0006. Optional features are switches that never delete data

**Status:** Accepted

## Context

Not every owner uses the wallet, federation, IPFS, audio, browser profiles, renders, plugin workers, walkthroughs or image generation. Unused parts still showed pages, ran jobs and failed health checks, and the only way to quiet them was to delete their data or configuration.

## Decision

- `server/services/feature-registry.js` lists the optional features with their API route prefixes. Each resolves from a stored override (`data/config/features.json`), then auto-detection, then its default (on, except image generation).
- A feature that is off: its routes answer `404 Feature disabled` through one middleware (`server/middleware/feature-gate.js`, mounted after the owner gate), its pages are replaced by a "turned off" notice, its nav entries and scheduler jobs are suspended and its health row shows Disabled.
- Turning a feature off never reads, moves or deletes its data; turning it back on restores everything.
- Features a run mode depends on (federation and the wallet on a bootstrap or lite node) are locked on.

## Consequences

- New routes of an optional feature must be added to its `routes` and new pages need `feature` in `client/src/config/navManifest.js` (a unit test checks the ids exist).
- Non-owners still get 401 before the feature gate, so the switch states are not disclosed.
- Every change is audited (`feature.enable`, `feature.disable`, `feature.reset`).

Sources: [SECURITY.md](../SECURITY.md#optional-features), [TROUBLESHOOTING.md](../TROUBLESHOOTING.md#system-health-card), `server/services/feature-registry.js`.
