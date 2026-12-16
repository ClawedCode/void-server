# 0033. The owner's own plugin statements are pinned on IPFS, and on Pinata by CID

**Status:** Accepted

## Context

Plugin statements (listings, reviews and retractions, [ADR 0023](0023-signed-plugin-statements.md)) use the published-record CID scheme, but were kept only in `data/federation/plugin-statements/` and served one hop at a time to verified and trusted peers. A listing or review could not be fetched by its CID by anyone else, and if the owner's server went away, so did their statements unless a peer happened to have pulled them ([#390](https://github.com/ClawedCode/void-server/issues/390)).

Published records are already pinned: on the local IPFS node when published, and on Pinata by their CID when the owner asks ([ADR 0014](0014-published-memory-records.md), [ADR 0016](0016-records-remote-pin-by-cid.md)). Statements differ in three ways that matter here:

- **Saving must not depend on IPFS.** A record is not published until the node has it (the publish fails with 502). A statement already works without IPFS (it reaches peers over federation), and signing a review should not fail because a node is down.
- **What is held is not all the owner's.** The statement store also holds what peers sent, within quotas. Those are other people's words, up to 5,000 of them; pinning them would spend the owner's node and Pinata plan on content they never chose and could be fed by a hostile peer.
- **There are few, and they are small.** At most 16 KiB each, and an owner signs a handful.

## Decision

1. **Only own statements.** A statement is pinned when it was signed on this server or by a wallet on it (the same rule decides what **Your statements** lists, so one signed by a since-removed wallet still shows). What peers sent is never pinned, locally or remotely; the remote pin lookup does not even see it as held (404).
2. **Saved first, pinned after.** A statement is stored, then its stored bytes, checked against its CID, are added to the IPFS node as a CID v1 raw block, which is its CID. Saving waits up to 3 seconds for the pin and answers what happened (`pin: { local: 'pinned' | 'failed' | 'pending' | 'off' }`); whatever it answers, and whatever throws while pinning, the statement stands. A node that returns another CID is not taken as the pin and that block is removed again. The pin is noted in the IPFS pin registry (`type: plugin-statement`, `source: void-plugin-statement`).
3. **Tried again until pinned.** A scheduled job, `plugin-statement-pins` (every 15 minutes, IPFS feature), pins every own statement the registry does not list, stopping at the first failure (the node is likely down). **Pin now** on the Discover tab runs it at once. After a snapshot restore every own statement is added again in the background, as own records are, since a new machine's node holds none.
4. **Pinata by CID, as records.** The remote pin job model of records is reused, not copied: `record-remote-pin.js` takes what it pins as a subject (its CID check, lookup, wording, jobs file and scheduler job), with records as the default, whose behaviour and file are unchanged. Statements have their own jobs file (`data/federation/plugin-statement-remote-pins.json`) and job (`plugin-statement-remote-pins`, IPFS feature), so neither kind can crowd out or rewrite the other's jobs. Their capability answer is kept separately too; the first statement pin asks Pinata once more.
5. **Pinata on the owner's click, or automatically only when asked for.** Turning Pinata on with a JWT on the IPFS page sends nothing by itself: an owner may have set it up only for manual uploads. As with records, each statement has **Pin on Pinata**. A separate setting, **Pin my statements on Pinata automatically** (off by default, `data/federation/plugin-statement-pins.json`), makes every own statement pinned on the node go to Pinata too (at most 10 new asks per run). A plan that cannot pin by CID, or a JWT Pinata rejects (401, kept as that key's answer for statements, unlike records), is not asked again automatically; it and a failed job wait for the owner's **Try again**. The owner sees each job and can check it, as on the Records tab.
6. **Never unpinned.** As with own records, an own statement is permanent: a replaced or retracted statement stays pinned, and the IPFS unpin paths (local and Pinata) refuse an own statement's CID in any spelling (409). The Pinata re-upload path refuses it too, since a re-upload would give it another CID.
7. **No format change.** Statements are pinned as the bytes they already are; the format and the fixture CIDs of ADR 0023 do not change.

## Consequences

- A listing or review the owner signed can be fetched by its CID from any IPFS node that finds it, and survives on Pinata when the owner pins it there, without peers having to pull it first. Peers still pull statements over federation, verified as before; pinning changes nothing about how they are trusted.
- Only this node holds a statement on IPFS (peers keep pulled statements in their store, not on IPFS), so a remote pin lands only if this node is reachable while Pinata searches. The owner is told so.
- A statement saved while the node is down is unpinned for up to 15 minutes; the Discover tab shows it as "Not pinned yet".
- The owner can never unpin their own statements from this server. That is the append-only promise ADR 0023 already made for the store, now kept on IPFS too.

Sources: `server/services/plugin-manager/statements/statement-pins.js`, `server/services/plugin-manager/statements/plugin-directory.js`, `server/services/federation/records/record-remote-pin.js` (`createRemotePins`, `RECORD_SUBJECT`, `nodeReachability`), `server/services/ipfs-service.js` (`assertUnpinnable`, `assertNotRecord`), `server/routes/plugins.js`, `server/services/backup-service.js` (`restoreRecords`), `client/src/components/plugins/OwnStatementsCard.jsx`, `client/src/components/federation/RemotePinControl.jsx`, `tests/unit/plugin-statement-pins.test.js`, [PLUGINS.md](../PLUGINS.md#pinning-your-statements), [FEDERATION.md](../FEDERATION.md#plugin-listings-and-reviews), [SECURITY.md](../SECURITY.md#plugin-listings-and-reviews), [DATA.md](../DATA.md#plugin-statement-remote-pins-datafederationplugin-statement-remote-pinsjson).
