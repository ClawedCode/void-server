// Variables git sets for a hook (or a caller exports) that point every git command at one repository, index or
// work tree, whatever directory the command runs in. A process that inherits them and runs `git init` or
// `git config` in a temporary directory acts on that repository instead.
const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']

/** @returns {object} a copy of env without the git location variables */
const withoutGitLocation = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !GIT_LOCATION_VARS.includes(name)))

module.exports = { GIT_LOCATION_VARS, withoutGitLocation }
