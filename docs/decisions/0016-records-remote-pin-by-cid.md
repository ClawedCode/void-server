# 0016. Records are pinned remotely by their CID, never re-uploaded

**Status:** Accepted

## Context

A published record is content-addressed: its CID is its identity, and patches, withdrawals and notes point at it ([ADR 0014](0014-published-memory-records.md)). The only remote pinning the server had was **Publish to Pinata** (`pinByHashToPinata`), which downloads the content from the local node and uploads it as a file. Pinata gives such an upload its own CID (a CID v0 file, not the record's CID v1 raw block), so a record pinned that way is a different object, and nothing that points at the record finds it ([#281](https://github.com/ClawedCode/void-server/issues/281)).

Pinning by CID has Pinata fetch the block from the IPFS network itself, so the CID stays the same. It has costs the re-upload path does not:

- **Plan.** Pinata offers pinning by CID on paid plans only; the JWT every install already has may not allow it.
- **Reachability.** Pinata has to find the block on the network, so a node holding it (this one, or a peer that mirrors it) must be reachable. Many nodes sit behind NAT.
- **Asynchrony.** The request only queues a job. Pinata answers later through its queue (`prechecking`, `searching`, `retrieving`, `backfilled`, or a failure: `expired` after a day of searching, `over_free_limit`, `over_max_size`, `invalid_object`, `bad_host_node`), and a pinned job leaves the queue.

**What Pinata documents (checked on 2026-12-13 at docs.pinata.cloud).** The current API: `POST /v3/files/public/pin_by_cid` (`{ cid, name, group_id, keyvalues, host_nodes }`, scope `org:files:write`), its queue at `GET /v3/files/public/pin_by_cid?cid=` and the pinned files at `GET /v3/files/public?cid=` (both `org:files:read`). The legacy API: `POST /pinning/pinByHash` (`{ hashToPin, pinataMetadata, pinataOptions: { hostNodes } }`), its queue at `GET /pinning/pinJobs?ipfs_pin_hash=` and the pinned files at `GET /data/pinList?cid=&status=pinned`. Neither page states which plans may call it or what a refusal looks like.

## Decision

1. **Pin by CID, or not at all.** A held record (own, imported by CID or mirrored) is pinned remotely only by its CID. The re-upload path refuses any CID the record store holds, in any spelling (409), and the IPFS page does not offer it for record pins. When the plan or key cannot pin by CID, the UI says so plainly; there is no fallback.
2. **v3 first, legacy when the key is refused there.** The v3 endpoint is Pinata's current API and the one its docs and SDK maintain, so it is tried first. A key scoped to legacy endpoints only is refused on v3 (401, 402 or 403); the legacy `pinByHash` is then tried, and a key that worked only there goes straight to it afterwards. Any other answer (a 5xx, a timeout) is a failed request, not a refusal, and is reported as such (502), so a passing outage never marks a plan unsupported.
3. **The first attempt is the capability check.** No call Pinata documents answers "may this key pin by CID" without pinning (`testAuthentication` says only that the key is valid, and a read of the queue needs only the read scope). The first pin's answer decides it, and it is kept for that key (a 16-hex SHA-256 prefix of the JWT, so another key starts unknown). A refusal of both APIs creates no job. A 401 from both is a rejected JWT (invalid or revoked), reported as such and not saved as a plan answer. **Try again** asks Pinata again, since a plan can change; a refused request pins nothing, so asking again is harmless.
4. **A remote pin is a tracked job.** Jobs are saved in `data/federation/record-remote-pins.json` with their state (`queued`, `searching`, `pinned`, `failed`), Pinata's own status and the next check. A scheduler job (`federation-record-remote-pins`, every 30 seconds, under the federation feature) checks each active job when it is due, with backoff from 30 seconds to 30 minutes: first the pinned files, then the queue, so a job that finished between the two reads is not missed. A job not pinned 26 hours after it was asked fails here (Pinata itself gives up after a day). Pinned and failed jobs notify the owner. A restart resumes the checks from the file. A run checks at most 20 jobs, and a check that finds Pinata unavailable (no answer, 429, 5xx, the key refused) ends the run and puts off every due job it did not reach by Pinata's `Retry-After` or the job's next backoff step, so an outage costs one request per run rather than one per job. A manual check and the scheduled one share one request per CID. A pinned job can be checked again; when Pinata no longer holds it, the job fails and the record can be pinned again.
5. **Host nodes only when they help.** When the node's reachability check says it is publicly reachable, its public multiaddresses go to Pinata as host nodes. Otherwise none are sent, because Pinata fails a job whose host node it cannot reach (`bad_host_node`), while a peer that mirrors the record may still serve it. The job keeps the reachability seen when it was asked, and the UI tells the owner to keep a reachable node online until the pin lands.

## Consequences

- Records keep one identity wherever they are pinned. The cost is a paid Pinata plan for this feature; free-plan owners see why it is unavailable and can still rely on peers that mirror their records.
- A job may take up to a day and may fail for reasons outside the server (an unreachable node, Pinata's limits). The owner sees each state and gets one notification when it settles.
- Pinata is the only remote pinning service. Another service that speaks the IPFS Pinning Service API could be added as another client with the same job model.
- Tests run against a stub Pinata server on loopback (`tests/unit/record-remote-pin.test.js`); the real API is never called by tests, so a change in Pinata's answers shows up only in use.

Sources: `server/services/federation/records/pinata-pin-by-cid.js`, `server/services/federation/records/record-remote-pin.js`, `server/routes/federation/records.js`, `server/services/ipfs-service.js` (`assertNotRecord`), `client/src/components/federation/RemotePinsCard.jsx`, [FEDERATION.md](../FEDERATION.md#pinning-a-record-on-pinata-by-its-cid), [DATA.md](../DATA.md#remote-pins-datafederationrecord-remote-pinsjson), [SECURITY.md](../SECURITY.md#published-records).
