// Badges on sidebar items (a count or a short word), keyed by nav item id: a manifest id such as
// 'memories', a child id such as 'prompts-templates', or a plugin entry id ('plugin:<name>' or
// 'plugin:<name>:<item path>'). Any module may set one:
//
//   import { setNavBadge, clearNavBadge } from '../lib/navBadges';
//   setNavBadge('memories', pending.length);   // 0, null or '' clears it
//
// A badge on a child also shows on its collapsed section. Static badges can live in the manifest
// (`badge` field); a value set here overrides them.
export const isEmptyBadge = value =>
  value === null || value === undefined || value === false || value === 0 || value === '';

export const createBadgeStore = () => {
  let badges = {};
  const listeners = new Set();
  const publish = next => {
    badges = next;
    listeners.forEach(fn => fn());
  };

  const clear = id => {
    if (!Object.prototype.hasOwnProperty.call(badges, id)) return;
    const { [id]: _removed, ...rest } = badges;
    publish(rest);
  };

  const set = (id, value) => {
    if (isEmptyBadge(value)) return clear(id);
    if (badges[id] !== value) publish({ ...badges, [id]: value });
  };

  const subscribe = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  return { set, clear, subscribe, getSnapshot: () => badges };
};

export const navBadges = createBadgeStore();
export const setNavBadge = (id, value) => navBadges.set(id, value);
export const clearNavBadge = id => navBadges.clear(id);
