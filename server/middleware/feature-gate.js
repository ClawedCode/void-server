// API routes of a feature the owner turned off (Settings › Features) answer 404 here, so no route file
// needs its own check. Each feature lists its route prefixes in services/feature-registry.js; a path
// under several prefixes (an IPFS route inside the federation API, say) needs every one of them on.
// Mounted after the owner gate: callers that are not the owner learn nothing about features.
const { getFeatureRegistry } = require('../services/feature-registry')

const createFeatureGate = (registry = getFeatureRegistry()) => (req, res, next) => {
  const off = registry.featuresForPath(req.path).find(id => !registry.isEnabled(id))
  if (!off) return next()
  res.status(404).json({ success: false, error: 'Feature disabled', feature: off })
}

module.exports = { createFeatureGate }
