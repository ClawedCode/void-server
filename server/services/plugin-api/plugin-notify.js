/**
 * Plugin Notify
 *
 * ctx.services.notify for plugins that declare the "notify" capability. The source is always
 * "plugin:<name>", dedupe keys are stored as "<name>:<key>" so a plugin can only fold repeats of its
 * own notifications, and each plugin may send RATE_LIMIT.max per minute. Calls past the limit resolve
 * to null (dropped, logged once per window) rather than rejecting, so a chatty plugin cannot crash the
 * server through an unawaited promise. Invalid input rejects with HttpError(400). A plugin asking for
 * 'critical' gets 'high'.
 */
const { HttpError } = require('../../lib/http-error');
const { getNotifications } = require('../notifications');

const RATE_LIMIT = { max: 30, windowMs: 60 * 1000 };
// 'critical' is kept for the core (failed backups, incidents): a plugin's most urgent notice is 'high'.
const PLUGIN_MAX_PRIORITY = 'high';
const MAX_DEDUP_KEY = 100;

// Send times per plugin name, shared across reloads so reloading does not reset a plugin's budget.
const sharedWindows = new Map();

function createPluginNotify(store = getNotifications(), pluginName, options = {}) {
  const now = options.now || Date.now;
  const log = options.log || ((line) => console.log(line));
  const windows = options.windows || sharedWindows;
  let warnedAt = -Infinity;

  // True when this call fits in the plugin's sliding one-minute window (and records it).
  const allow = () => {
    const t = now();
    const recent = (windows.get(pluginName) || []).filter(at => t - at < RATE_LIMIT.windowMs);
    windows.set(pluginName, recent);
    if (recent.length >= RATE_LIMIT.max) {
      if (t - warnedAt >= RATE_LIMIT.windowMs) {
        warnedAt = t;
        log(`⚠️ ${pluginName} passed ${RATE_LIMIT.max} notifications a minute; dropping the rest of this minute`);
      }
      return false;
    }
    recent.push(t);
    return true;
  };

  // notify({ title, body, priority, dedupKey, link }) -> the stored item, or null when rate-limited
  return async ({ title, body, priority, dedupKey, link } = {}) => {
    if (dedupKey !== undefined && dedupKey !== null &&
      (typeof dedupKey !== 'string' || !dedupKey || dedupKey.length > MAX_DEDUP_KEY)) {
      throw new HttpError(400, `dedupKey must be a string of 1-${MAX_DEDUP_KEY} characters`);
    }
    if (!allow()) return null;
    return store.notify({
      title,
      body,
      priority: priority === 'critical' ? PLUGIN_MAX_PRIORITY : priority,
      link,
      source: `plugin:${pluginName}`,
      dedupKey: dedupKey ? `${pluginName}:${dedupKey}` : null
    });
  };
}

module.exports = { createPluginNotify, RATE_LIMIT };
