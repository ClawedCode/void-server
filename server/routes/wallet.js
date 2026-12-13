/**
 * Wallet Routes
 *
 * Express routes for wallet management, token operations, and message signing. Failures answer a real
 * status through the error handler (400 bad input, 404 unknown wallet or address, 409 addresses that
 * already exist, 502/503 when Jupiter or the RPC fails or is not configured) with { success: false, error }.
 */

const express = require('express');
const walletService = require('../services/wallet/wallet-service');
const { HttpError } = require('../lib/http-error');
const { parseRitualReceipt, formatWitnessPost } = require('../services/wallet/ritual-signer');
const audit = require('../services/audit-log');

const router = express.Router();

// Initialize wallet service on module load
walletService.configure({});

// After addresses are added: published records they signed that are held here as imported or mirrored become own
// (required here, not at load: the record service wires in this wallet service)
const claimOwnRecords = () => {
  require('../services/federation/records/record-service').getRecordService().claimOwnRecords()
    .catch((err) => console.log(`⚠️ Could not claim own records: ${err.message}`));
};

// Get wallet groups
router.get('/api/wallet/groups', async (req, res) => {
  const groups = walletService.getWalletGroups();
  const addressCount = groups.reduce((sum, g) => sum + g.addresses.length, 0);

  // Fetch balances for each address
  for (const group of groups) {
    for (const addr of group.addresses) {
      addr.balance = await walletService.getBalance(addr.publicKey).catch(() => 0);
    }
  }

  console.log(`✅ Loaded ${groups.length} groups with ${addressCount} addresses`);
  res.json({ success: true, groups });
});

// Get known tokens (must be before /:id route)
router.get('/api/wallet/known-tokens', (req, res) => {
  const tokens = walletService.loadKnownTokens();
  const tokenCount = Object.keys(tokens.tokens).length;
  console.log(`✅ Loaded ${tokenCount} known tokens`);
  res.json({ success: true, tokens: tokens.tokens });
});

// Get settings (must be before /:id route)
router.get('/api/wallet/settings', (req, res) => {
  const settings = walletService.getSettings();
  console.log(`✅ Settings retrieved`);
  res.json({ success: true, settings });
});

// Save settings (must be before /:id route)
router.post('/api/wallet/settings', (req, res) => {
  const { heliusApiKey, jupiterApiKey, rpcUrl } = req.body;

  const result = walletService.saveSettings({
    heliusApiKey: heliusApiKey || null,
    jupiterApiKey: jupiterApiKey || null,
    rpcUrl: rpcUrl || null
  });

  console.log(`✅ Settings saved`);
  audit.record(req, 'config.wallet.settings', null, { heliusApiKey: Boolean(heliusApiKey), jupiterApiKey: Boolean(jupiterApiKey), rpcUrl: Boolean(rpcUrl) });
  res.json(result);
});

// Get wallet details with balances
router.get('/api/wallet/:id', async (req, res) => {
  const wallet = walletService.getWallet(req.params.id);
  if (!wallet) {
    console.log(`❌ Wallet not found: ${req.params.id}`);
    return res.status(404).json({ success: false, error: 'Wallet not found' });
  }

  wallet.balance = await walletService.getBalance(wallet.publicKey).catch(() => 0);
  wallet.tokens = await walletService.getTokenBalances(wallet.publicKey).catch(() => []);

  console.log(`✅ Loaded wallet ${wallet.label} (${wallet.balance.toFixed(4)} SOL)`);
  res.json({ success: true, wallet });
});

// Preview addresses from seed
router.post('/api/wallet/derive', (req, res) => {
  const { seedPhrase, count = 10 } = req.body;
  if (!seedPhrase) {
    console.log(`❌ Seed phrase required`);
    return res.status(400).json({ success: false, error: 'Seed phrase required' });
  }

  const addresses = walletService.deriveAddresses(seedPhrase, count);
  console.log(`✅ Derived ${addresses.length} addresses`);
  res.json({ success: true, addresses });
});

// Create wallet
router.post('/api/wallet/create', (req, res) => {
  const { name, seedPhrase, accountIndices = [0] } = req.body;
  if (!name || !seedPhrase) {
    console.log(`❌ Name and seed phrase required`);
    return res.status(400).json({ success: false, error: 'Name and seed phrase required' });
  }

  const result = walletService.createWallet(name, seedPhrase, accountIndices);
  console.log(`✅ Created wallet "${name}" with ${result.addresses.length} addresses`);
  audit.record(req, 'wallet.create', name, { addresses: result.addresses.length });
  claimOwnRecords();
  res.json(result);
});

// Derive more addresses from existing wallet
router.post('/api/wallet/:id/derive-more', (req, res) => {
  const { count = 20 } = req.body;
  const result = walletService.deriveMoreAddresses(req.params.id, count);
  console.log(`✅ Derived ${result.wallets.length} addresses`);
  claimOwnRecords();
  res.json(result);
});

// Get seed phrase for wallet group
router.get('/api/wallet/:id/seed', (req, res) => {
  const result = walletService.getSeedPhrase(req.params.id);
  console.log(`✅ Seed phrase retrieved`);
  audit.record(req, 'wallet.seed.export', req.params.id);
  res.json(result);
});

// Import additional addresses
router.post('/api/wallet/:id/import-addresses', (req, res) => {
  const { accountIndices, baseName } = req.body;
  if (!accountIndices || !Array.isArray(accountIndices)) {
    console.log(`❌ accountIndices array required`);
    return res.status(400).json({ success: false, error: 'accountIndices array required' });
  }

  const result = walletService.importAdditionalAddresses(
    req.params.id,
    accountIndices,
    baseName || 'Wallet'
  );
  console.log(`✅ Imported ${result.addresses.length} addresses`);
  claimOwnRecords();
  res.json(result);
});

// Delete wallet
router.delete('/api/wallet/:id', (req, res) => {
  const result = walletService.deleteWallet(req.params.id);
  console.log(`✅ Deleted: ${result.deleted}`);
  audit.record(req, 'wallet.delete', req.params.id);
  res.json(result);
});

// Update address label
router.patch('/api/wallet/:id/label', (req, res) => {
  const { label } = req.body;
  if (!label) {
    console.log(`❌ Label required`);
    return res.status(400).json({ success: false, error: 'Label required' });
  }

  const result = walletService.updateLabel(req.params.id, label);
  console.log(`✅ Updated label to "${label}"`);
  res.json(result);
});

// Send transaction
router.post('/api/wallet/:id/send', async (req, res) => {
  const { recipient, amount, tokenMint } = req.body;
  if (!recipient || amount === undefined) {
    console.log(`❌ Recipient and amount required`);
    return res.status(400).json({ success: false, error: 'Recipient and amount required' });
  }

  const details = { recipient, token: tokenMint || 'SOL' };
  const result = await walletService.sendTransaction({
    walletId: req.params.id,
    recipient,
    amount: parseFloat(amount),
    tokenMint
  }).catch((err) => {
    audit.record(req, 'wallet.send', req.params.id, { ...details, success: false });
    throw err;
  });
  console.log(`✅ Transaction sent: ${result.signature?.slice(0, 16)}...`);
  audit.record(req, 'wallet.send', req.params.id, { ...details, success: true, signature: result.signature });
  res.json(result);
});

// Sign message
router.post('/api/wallet/sign', (req, res) => {
  const { publicKey, message } = req.body;
  if (!publicKey || !message) {
    console.log(`❌ Public key and message required`);
    return res.status(400).json({ success: false, error: 'Public key and message required' });
  }

  const result = walletService.signMessage(publicKey, message);
  if (!result.success) throw new HttpError(404, result.error);
  console.log(`✅ Message signed`);
  audit.record(req, 'wallet.sign', publicKey, { messageLength: String(message).length });
  res.json(result);
});

// Sign a Void MUD Convergence Witness Receipt (CW1) and format ready-to-post X mention
router.post('/api/wallet/sign-ritual', (req, res) => {
  const { publicKey, receiptText, payload, serverProof } = req.body || {};
  if (!publicKey) {
    return res.status(400).json({ success: false, error: 'publicKey is required' });
  }

  const parsed = parseRitualReceipt({ receiptText, payload, serverProof });
  if (!parsed.valid) {
    return res.status(400).json({ success: false, error: parsed.error });
  }

  const signed = walletService.signMessage(publicKey, parsed.signMessage);
  if (!signed.success) throw new HttpError(404, signed.error);

  const formatted = formatWitnessPost({
    payload: parsed.payload,
    serverProof: parsed.serverProof,
    publicKey,
    signature: signed.signature
  });

  console.log(`◈ Signed Convergence Witness ritual for ${publicKey.slice(0, 8)}... (${formatted.charCount} chars)`);
  audit.record(req, 'wallet.sign', publicKey, { kind: 'ritual' });
  res.json({
    success: true,
    payload: parsed.payload,
    serverProof: parsed.serverProof,
    signMessage: parsed.signMessage,
    publicKey,
    signature: signed.signature,
    ...formatted
  });
});

// Buy token with SOL
router.post('/api/wallet/:id/buy', async (req, res) => {
  const { tokenMint, solAmount } = req.body;
  if (!tokenMint || solAmount === undefined) {
    console.log(`❌ Token mint and SOL amount required`);
    return res.status(400).json({ success: false, error: 'Token mint and SOL amount required' });
  }

  const result = await walletService.buyToken({
    walletId: req.params.id,
    tokenMint,
    solAmount: parseFloat(solAmount)
  }).catch((err) => {
    audit.record(req, 'wallet.buy', req.params.id, { token: tokenMint, success: false });
    throw err;
  });
  if (result.success) {
    console.log(`✅ Bought ${result.outputAmount} ${result.tokenSymbol}: ${result.signature?.slice(0, 16)}...`);
  } else {
    console.log(`❌ Buy failed: ${result.error}`);
  }
  audit.record(req, 'wallet.buy', req.params.id, { token: tokenMint, success: result.success === true, signature: result.signature });
  // A transaction that was sent but failed or went unconfirmed keeps its signature, so the page can link it
  res.status(result.success ? 200 : 502).json(result);
});

module.exports = router;
