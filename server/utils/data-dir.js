// Root of all persisted user data. Defaults to <repo>/data; VOID_DATA_DIR overrides it
// (e.g. a throwaway directory for the boot smoke test).
const path = require('path');

const DATA_DIR = path.resolve(process.env.VOID_DATA_DIR || path.join(__dirname, '../../data'));

const dataPath = (...parts) => path.join(DATA_DIR, ...parts);

module.exports = { DATA_DIR, dataPath };
