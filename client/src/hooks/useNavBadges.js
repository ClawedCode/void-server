import { useSyncExternalStore } from 'react';
import { navBadges } from '../lib/navBadges';

// Badge map for the sidebar ({ [navItemId]: value }); set entries with setNavBadge from lib/navBadges.
export const useNavBadges = () => useSyncExternalStore(navBadges.subscribe, navBadges.getSnapshot);
