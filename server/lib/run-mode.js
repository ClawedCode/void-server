// How this process runs. Lite mode is a 60-second sovereign node (federation relay plus the wallet's
// ritual signer, no Docker, Neo4j or Ollama); bootstrap mode is a lightweight DHT/relay node. Lite
// implies bootstrap. Read once from the environment and argv, shared by index.js and the services.
const LITE_MODE = process.env.VOID_LITE_MODE === 'true' || process.argv.includes('--lite')
const BOOTSTRAP_MODE = process.env.BOOTSTRAP_MODE === 'true' || LITE_MODE

module.exports = { LITE_MODE, BOOTSTRAP_MODE }
