/**
 * Plugin Schedule
 *
 * ctx.services.schedule for plugins that declare the "schedule" capability. Job ids are
 * namespaced as "<plugin-name>:<id>", the owner is always the plugin, and a plugin can only
 * list, run or unregister its own jobs. Settings ownership (ownsSettings/onUpdate) is core-only.
 */
const { assertSafeId } = require('../../lib/safe-path');

function createPluginSchedule(scheduler, pluginName) {
  const qualify = (id) => `${pluginName}:${assertSafeId(id, 'job id')}`;
  const isOwn = (job) => job.owner === pluginName;

  // register({ id, name, schedule, run, enabled, maxRuntimeMs, conflictsWith }) -> job status
  const register = ({ id, name, schedule, run, enabled, maxRuntimeMs, conflictsWith } = {}) => scheduler.register({
    id: qualify(id),
    name: name === undefined ? id : name,
    owner: pluginName,
    schedule,
    run,
    enabled,
    maxRuntimeMs,
    conflictsWith: Array.isArray(conflictsWith) ? conflictsWith.map(qualify) : conflictsWith
  });

  return {
    register,
    unregister: (id) => scheduler.unregister(qualify(id)),
    list: () => scheduler.list().filter(isOwn),
    get: (id) => scheduler.get(qualify(id)),
    // Starts the job now; resolves with its status once it has started
    runNow: (id) => Promise.resolve().then(() => scheduler.runNow(qualify(id))).then(({ job }) => job)
  };
}

module.exports = { createPluginSchedule };
