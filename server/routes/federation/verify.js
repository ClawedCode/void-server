// Peer verification (challenge-response) and secure messaging between servers

const express = require('express');
const { getFederationService } = require('../../services/federation/federation-service');
const { requireFederationRole } = require('../../middleware/federation-auth');
const { getMemorySyncService } = require('../../services/federation/memory-sync-service');
const audioSyncService = require('../../services/federation/audio-sync-service');
const { peerHasTrust, DATA_MESSAGE_TYPES, DATA_TRUST_LEVELS } = require('../../services/federation/peer-trust');

const router = express.Router();

// POST /api/federation/verify/challenge - Generate a challenge for a peer
router.post('/verify/challenge', (req, res) => {

  const federation = getFederationService();
  const { serverId } = req.body || {};
  const challenge = federation.createChallenge(serverId);

  res.json({
    success: true,
    challenge,
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey
  });
});

// POST /api/federation/verify/respond - Respond to a challenge from another server
router.post('/verify/respond', (req, res) => {
  const { challenge } = req.body;

  if (!challenge) {
    return res.status(400).json({ success: false, error: 'challenge required' });
  }

  const federation = getFederationService();
  const response = federation.answerChallenge(challenge);

  res.json({
    success: true,
    response,
    serverId: federation.identity.serverId,
    publicKey: federation.identity.publicKey
  });
});

// POST /api/federation/verify/complete - Verify a peer's challenge response
router.post('/verify/complete', (req, res) => {
  const { serverId, challenge, response } = req.body;

  if (!serverId || !challenge || !response) {
    return res.status(400).json({ success: false, error: 'serverId, challenge, and response required' });
  }

  const federation = getFederationService();
  const peer = federation.getPeer(serverId);

  if (!peer) {
    return res.status(404).json({ success: false, error: 'Peer not found' });
  }

  // Proving a key does not lift a block: only the owner unblocks
  if (peer.trustLevel === 'blocked') {
    console.log(`❌ Peer ${serverId} verification refused: blocked`);
    return res.status(403).json({ success: false, verified: false, trustLevel: 'blocked', error: 'Peer is blocked' });
  }

  const isValid = federation.verifyChallenge(challenge, response, peer.publicKey, serverId);

  if (isValid) {
    federation.raiseTrust(serverId, 'verified');
    console.log(`✅ Peer ${serverId} verified`);
  } else {
    console.log(`❌ Peer ${serverId} verification failed`);
  }

  res.json({
    success: isValid,
    verified: isValid,
    trustLevel: peer.trustLevel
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

  console.log(`✅ Received message from ${fromServerId}: ${message.type || 'unknown type'}`);

  // Handle different message types
  const response = await handleFederationMessage(message, peer, federation);

  res.json({
    success: true,
    response
  });
});

// POST /api/federation/ping - Simple health check from a peer
router.post('/ping', (req, res) => {
  const { fromServerId } = req.body;

  const federation = getFederationService();

  if (fromServerId) {
    federation.updatePeerHealth(fromServerId, true);
  }

  res.json({
    success: true,
    serverId: federation.identity.serverId,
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

// POST /api/federation/verify-peer - Perform mutual verification with a peer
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
      const exportData = await syncService.exportMemories(message.filters || {});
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
        dryRun: message.dryRun || false
      });
      return {
        type: 'memory_share_response',
        ...result
      };
    }

    case 'audio_query': {
      // Handle audio export request from peer
      const audioExport = await audioSyncService.exportTracks(message.filters || {});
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
        dryRun: message.dryRun || false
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
