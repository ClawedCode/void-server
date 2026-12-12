// The core helpers the plugin receives as ctx.lib, bound into its status errors as the plugin entry does
const { useCore } = require('../../server/errors')

const lib = {
  ...require('../../../../server/lib/http-error'),
  ...require('../../../../server/lib/safe-path'),
  ...require('../../../../server/lib/atomic-json')
}
useCore(lib)

module.exports = lib
