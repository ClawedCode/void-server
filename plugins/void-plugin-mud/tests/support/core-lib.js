// The core helpers the plugin receives as ctx.lib, bound into its json-store adapter as the plugin entry does
const { useCore } = require('../../server/lib/json-store')

const lib = {
  ...require('../../../../server/lib/http-error'),
  ...require('../../../../server/lib/safe-path'),
  ...require('../../../../server/lib/atomic-json')
}
useCore(lib)

module.exports = lib
