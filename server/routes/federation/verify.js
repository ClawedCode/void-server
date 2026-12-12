// Peer verification (challenge-response) and secure messaging between servers.
// Verification is something the owner's server does to a peer (/verify-peer, which calls the peer's
// /verify/respond); no route lets a caller verify itself.

const express = require('express');
const { getFederationService, VERIFY_PROTOCOL, isChallengeField } = require('../../services/federation/federation-service');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { getMemorySyncService } = require('../../services/federation/memory-sync-service');
const audioSyncService = require('../../services/federation/audio-sync-service');
const { peerHasTrust, proofTimestamp, isFresh, useProofOnce, DATA_MESSAGE_TYPES, DATA_TRUST_LEVELS } = require('../../services/federation/peer-trust');
const audit = require('../../services/audit-log');

const router = express.Router();

// POST /api/federation/verify/respond - Prove this server's key to a server that is verifying it
// Signs the caller's challenge together with both server IDs. Trust is never changed here: a server
// raises a peer's trust only in its own /verify-peer, after checking such an answer.
router.post('/verify/respond', (req, res) => {
  const { challenge, serverId } = req.body || {};

  if (!isChallengeField(challenge) || !isChallengeField(serverId)) {
    return res.status(400).json({ success: false, error: 'challenge and serverId (the verifying server) required' });
  }

  const federation = getFederationService();

  res.json({
    success: true,
    protocol: VERIFY_PROTOCOL,
    response: federation.answerChallenge(challenge, serverId),
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey
  });
});

// POST /api/federation/message - Receive an encrypted message from a peer
router.post('/message', async (req, res) => {
  const { fromServerId, encrypted, signature } = req.body;

  if (!fromServerId || !encrypted || !signature) {
    return res.status(400).json({ success: false, error: 'fromServerId, encrypted, and signature required' });
  }

  const federation = getFederationService();
  const peer = federation.getPeer(fromServerId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Unknown peer' });
  }

  // Verify signature
  if (!federation.verify(encrypted, signature, peer.publicKey)) {
    console.log(`❌ Invalid signature from ${fromServerId}`);
    return res.status(401).json({ success: false, error: 'Invalid signature' });
  }

  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Message from ${fromServerId} refused: blocked`);
    return res.status(403).json({ success: false, error: 'Peer is blocked' });
  }

  // Decrypt message
  const message = federation.decrypt(encrypted, peer.publicKey);

  if (!message) {
    console.log(`❌ Failed to decrypt message from ${fromServerId}`);
    return res.status(400).json({ success: false, error: 'Decryption failed' });
  }

  // A message carries the time it was made (sendSecureMessage) and is accepted once while that time
  // is fresh: a captured one cannot be sent again, now or later. The nonce it was encrypted under
  // tells messages apart.
  const sentAt = proofTimestamp(message.timestamp);
  const replayed = isFresh(sentAt)
    ? useProofOnce(fromServerId, `message:${encrypted.nonce}`, sentAt)
    : { status: 403, error: 'Message is more than 5 minutes old or ahead: check the clocks of both servers' };
  if (replayed) {
    console.log(`❌ Message from ${fromServerId} refused: ${replayed.error}`);
    return res.status(replayed.status).json({ success: false, error: replayed.error });
  }

  console.log(`✅ Received message from ${fromServerId}: ${message.type || 'unknown type'}`);

  // Handle different message types
  const response = await handleFederationMessage(message, peer, federation);

  res.json({
    success: true,
    response
  });
});

// POST /api/federation/ping - Simple health check from a peer
// Answers whoever asks and records nothing: the caller is not authenticated, so the server ID it
// names (fromServerId) says nothing about that peer's health. A peer's health score moves only on
// what this server sees itself (its own checks and messages, the relay).
router.post('/ping', (req, res) => {
  const federation = getFederationService();

  res.json({
    success: true,
    serverId: federation.identity.serverId,
    // A DHT node's ID is the hash of this key: bootstrapping from this server needs it
    publicKey: federation.identity.publicKey,
    capabilities: federation.capabilities,
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// POST /api/federation/secure-message - Send a secure message to a peer
router.post('/secure-message', requireFederationRole('admin'), async (req, res) => {
  const { serverId, message } = req.body;

  if (!serverId || !message) {
    return res.status(400).json({ success: false, error: 'serverId and message required' });
  }

  const federation = getFederationService();
  const result = await federation.sendSecureMessage(serverId, message);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// POST /api/federation/verify-peer - Verify a peer: challenge it and check its signature against the key held for it
router.post('/verify-peer', requireFederationRole('admin'), async (req, res) => {
  const { serverId } = req.body;

  if (!serverId) {
    return res.status(400).json({ success: false, error: 'serverId required' });
  }

  const federation = getFederationService();
  const result = await federation.verifyPeer(serverId);

  if (!result.success) {
    return res.status(400).json(result);
  }

  audit.record(req, 'federation.peer.verify', serverId, { trustLevel: result.trustLevel });
  res.json(result);
});

// POST /api/federation/test-crypto - Test encryption/decryption (for debugging)
router.post('/test-crypto', requireFederationRole('admin'), (req, res) => {

  const federation = getFederationService();

  // Test self-encryption/decryption
  const testMessage = {
    type: 'test',
    data: 'Hello, secure world!',
    timestamp: Date.now()
  };

  // Encrypt for ourselves (using our own public key)
  const encrypted = federation.encrypt(testMessage, federation.identity.publicKey);
  if (!encrypted) {
    return res.status(500).json({ success: false, error: 'Encryption failed' });
  }

  // Decrypt
  const decrypted = federation.decrypt(encrypted, federation.identity.publicKey);
  if (!decrypted) {
    return res.status(500).json({ success: false, error: 'Decryption failed' });
  }

  // Verify the message matches
  const matches = JSON.stringify(testMessage) === JSON.stringify(decrypted);

  // Test signing
  const signature = federation.sign(testMessage);
  const verified = federation.verify(testMessage, signature, federation.identity.publicKey);

  res.json({
    success: true,
    encryption: {
      original: testMessage,
      encrypted: { nonce: encrypted.nonce.slice(0, 16) + '...', ciphertext: encrypted.ciphertext.slice(0, 16) + '...' },
      decrypted,
      matches
    },
    signing: {
      signature: signature.slice(0, 16) + '...',
      verified
    }
  });
});

/**
 * Handle incoming federation messages
 */
async function handleFederationMessage(message, peer, federation) {
  if (DATA_MESSAGE_TYPES.has(message.type) && !peerHasTrust(peer, DATA_TRUST_LEVELS)) {
    console.log(`❌ ${message.type} refused: peer ${peer.serverId} is ${peer.trustLevel || 'unknown'}`);
    return {
      type: `${message.type}_response`,
      success: false,
      error: `Insufficient trust level. Required: ${DATA_TRUST_LEVELS.join(' or ')}. Current: ${peer.trustLevel || 'unknown'}`
    };
  }

  const syncService = getMemorySyncService();

  switch (message.type) {
    case 'memory_query': {
      // Handle memory export request from peer
      const exportData = await syncService.exportMemories(message.filters);
      return {
        type: 'memory_query_response',
        success: true,
        data: exportData
      };
    }

    case 'memory_share': {
      // Handle memory import from peer
      if (!message.exportData) {
        return { type: 'memory_share_response', success: false, error: 'No export data provided' };
      }
      const result = await syncService.importMemories(message.exportData, {
        skipDuplicates: true,
        dryRun: message.dryRun || false,
        expectedSource: peer.serverId
      });
      return {
        type: 'memory_share_response',
        ...result
      };
    }

    case 'audio_query': {
      // Handle audio export request from peer
      const audioExport = await audioSyncService.exportTracks(message.filters);
      return {
        type: 'audio_query_response',
        success: true,
        data: audioExport
      };
    }

    case 'audio_share': {
      // Handle audio import from peer
      if (!message.exportData) {
        return { type: 'audio_share_response', success: false, error: 'No export data provided' };
      }
      const audioResult = await audioSyncService.importTracks(message.exportData, {
        skipDuplicates: true,
        dryRun: message.dryRun || false,
        expectedSource: peer.serverId
      });
      return {
        type: 'audio_share_response',
        ...audioResult
      };
    }

    case 'capability_check':
      return {
        type: 'capability_response',
        capabilities: federation.capabilities
      };

    default:
      return { type: 'unknown', status: 'unrecognized_message_type' };
  }
}

module.exports = router;
module.exports.handleFederationMessage = handleFederationMessage;
