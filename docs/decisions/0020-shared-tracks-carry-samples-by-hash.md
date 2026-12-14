# 0020. Shared Strudel tracks carry their sample files by hash

**Status:** Accepted

## Context

A Strudel track can play sample files from `data/audio/samples/`, named in its code as `'samples/<file>'` ([MEDIA.md](../MEDIA.md#samples)). Until now federation shared a track's code only, so a track that used samples arrived broken on the peer and failed its checks with `sample-missing` ([#343](https://github.com/ClawedCode/void-server/issues/343)). Several things rule out the obvious fixes:

- Exports travel through capped bodies (`FEDERATION_MAX_BODY_SIZE`, 5 MiB by default), while one sample file may be 16 MiB.
- Each owner chooses their own sample names. A peer's `kick.wav` is not the owner's `kick.wav`, and a peer must never be able to replace or shadow the owner's file.
- Peer content is reviewed before it runs ([FEDERATION.md](../FEDERATION.md#sharing-audio)), and what arrives must be what was signed.

## Decision

1. **The signed manifest lists the files by hash.** An export's manifest gains `samples: [{ track, name, sha256, size }]`, one entry per file an exported Strudel track names and the server has (for a peer's track, only the files it brought), with caps per track and per export. The server's manifest signature covers the list. The per-track item digest and the wallet signature are unchanged, so servers without this change still read every export exactly as before.
2. **Bytes are fetched by hash, not embedded.** The importer asks the exporter for each file it lacks with `GET /api/federation/audio/samples/:sha256`. That route has the same peer gate as the export, and it serves only files that an exportable track uses. A Strudel track that names a file the manifest does not list for it is refused. A file is kept only if the code names it, the manifest lists it for that track, and the bytes have the listed size and SHA-256. It must then pass the upload checks: name rule, size cap and audio sniffing. Each request stays within one file's cap, and identical bytes are fetched once.
3. **Peer files never take the owner's names.** A peer's file is stored as `<stem>-<12 hex of its sha256>.<ext>`, and the peer track's code is rewritten to that name before it is stored, at the source positions the renderer's own scanner reads (so escapes cannot hide a reference). The rename happens even when the file does not arrive, so a track fails its checks rather than quietly playing another file of the owner's. The exception is a file the owner already has with the same bytes under the same name: it is used as is. The track's `provenance.samples` records each file and what became of it, and the track keeps waiting for review.

## Consequences

- Shared Strudel tracks play on the receiving server once approved, with the sounds the exporter used, and re-sharing an approved peer track passes its files on.
- A peer reachable only through the relay has no address to fetch from. Its tracks arrive with their files listed as not received, and the code points at the missing content names. Carrying files over the relay, and fetching a missing file again on a later sync, are tracked in [#350](https://github.com/ClawedCode/void-server/issues/350).
- The stored code of a peer track can differ from the code received, by the sample names only. `provenance.samples` says which names changed, and the code shown for review is the code that runs.
- Peer files show up in **Audio › Samples** next to the owner's, with the tracks that use them. Deleting a peer track deletes the files it brought that no other track uses.

Sources: [#343](https://github.com/ClawedCode/void-server/issues/343), [FEDERATION.md](../FEDERATION.md#sample-files), [ADR 0015](0015-audio-engines.md).
