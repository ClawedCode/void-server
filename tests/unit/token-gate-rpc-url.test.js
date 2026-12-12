const { test } = require('node:test')
const assert = require('node:assert/strict')
const { rpcUrlFromEnv } = require('../../server/services/federation/token-gate-service')

test('an explicit SOLANA_RPC_URL wins even without a Helius key', () => {
  assert.equal(rpcUrlFromEnv({ SOLANA_RPC_URL: 'https://rpc.example.test' }), 'https://rpc.example.test')
})

test('a Helius key is used when no RPC URL is set', () => {
  assert.equal(rpcUrlFromEnv({ HELIUS_API_KEY: 'k' }), 'https://mainnet.helius-rpc.com/?api-key=k')
})

test('falls back to the public mainnet RPC', () => {
  assert.equal(rpcUrlFromEnv({}), 'https://api.mainnet-beta.solana.com')
})
