// Root of all persisted user data. Defaults to <repo>/data; VOID_DATA_DIR overrides it
// (e.g. a throwaway directory for the boot smoke test).
//
// Under the node:test runner (NODE_TEST_CONTEXT is set in every test process it starts) without VOID_DATA_DIR, it is
// a fresh temporary directory instead, so a test run directly with `node --test` can never read or overwrite the
// owner's data/. `npm run test:unit` sets VOID_DATA_DIR itself.
const fs = require('fs');
const os = require('os');
const path = require('path');

const defaultDir = () => (process.env.NODE_TEST_CONTEXT
  ? fs.mkdtempSync(path.join(os.tmpdir(), 'void-test-data-'))
  : path.join(__dirname, '../../data'));

const DATA_DIR = path.resolve(process.env.VOID_DATA_DIR || defaultDir());

const dataPath = (...parts) => path.join(DATA_DIR, ...parts);

module.exports = { DATA_DIR, dataPath };
