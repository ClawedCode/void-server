// What ties the items of a memory or audio export to its signed manifest, for the exporting and the
// importing side alike.
//
// A manifest is signed with the exporting server's key and lists two hashes per item:
// - contentHashes: the hash peers know an item by and deduplicate on. It covers what makes two items
//   "the same" (a memory's text, category and tags; a track's mood and musical fingerprint), not every field.
// - itemHashes: a digest of every field of the item that an importer stores (itemDigest), so an item
//   cannot be altered or swapped under a manifest that was signed for another one.
// The importer recomputes both from what it received; nothing an item says about itself is taken on trust.
const crypto = require('crypto');
const { legacyPeersAllowed } = require('./peer-trust');

const HASH = /^[a-f0-9]{64}$/;
const MAX_EXPORT_LIMIT = 10000;

const isHash = (value) => typeof value === 'string' && HASH.test(value);

/**
 * Digest of an item's fields, in a fixed order: the same on both servers whatever the key order of
 * the JSON in between. `kind` ('memory', 'audio') keeps one kind of item from standing in for another.
 */
const itemDigest = (kind, fields) =>
  crypto.createHash('sha256').update(JSON.stringify(['void-federation-item', kind, ...fields])).digest('hex');

// ---- Export filters: the only request fields that reach an export ----

/** A `since` filter that is a date, or undefined */
const sinceFilter = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : undefined);

/** A `limit` filter that is a positive whole number, capped, or undefined */
const limitFilter = (value) => (Number.isInteger(value) && value > 0 ? Math.min(value, MAX_EXPORT_LIMIT) : undefined);

/** `filters` without the entries that are undefined: what the export applies and its manifest records */
const definedFilters = (filters) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined));

// ---- Import: items against the manifest ----

const hashSet = (list) => (Array.isArray(list) && list.every(isHash) ? new Set(list) : null);

/**
 * The hashes a verified manifest lists, as { contentHashes, itemHashes } (sets), or { error }.
 * `itemHashes` is null for the export of a release that did not list them (0.17.5 and older), which
 * is only accepted with FEDERATION_ALLOW_LEGACY_PEERS=true: its items are then held to the content
 * hashes alone.
 */
function manifestBinding(manifest) {
  const contentHashes = hashSet(manifest.contentHashes);
  if (!contentHashes) return { error: 'The manifest does not list the content hashes of its items' };

  const itemHashes = hashSet(manifest.itemHashes);
  if (!itemHashes && manifest.itemHashes !== undefined) return { error: 'The manifest\'s item hashes are not a list of hashes' };
  if (!itemHashes && !legacyPeersAllowed()) {
    return {
      error: 'This export does not list item hashes, so its items cannot be checked against the signed manifest. It comes from an older release: update the server that made it, or set FEDERATION_ALLOW_LEGACY_PEERS=true on this server'
    };
  }
  return { contentHashes, itemHashes };
}

/**
 * Why a received item is not one the manifest was signed for, or null.
 * @param {{contentHashes: Set<string>, itemHashes: Set<string>|null}} binding - From manifestBinding
 * @param {object} item - The received item, with its `federation` claims
 * @param {object} computed - What this server worked out from the item's content
 * @param {string} computed.sourceServerId - The server that signed the manifest
 * @param {string} computed.contentHash
 * @param {string} computed.digest - itemDigest of the item
 */
function itemMismatch(binding, item, { sourceServerId, contentHash, digest }) {
  if (item.federation.sourceServerId !== sourceServerId) return 'Names a different source server than the manifest';
  if (item.federation.contentHash !== contentHash) return 'Content hash does not match the content';
  if (!binding.contentHashes.has(contentHash)) return 'Not listed in the signed manifest';
  if (binding.itemHashes && !binding.itemHashes.has(digest)) return 'Content does not match the signed manifest';
  return null;
}

module.exports = {
  isHash,
  itemDigest,
  sinceFilter,
  limitFilter,
  definedFilters,
  manifestBinding,
  itemMismatch
};
