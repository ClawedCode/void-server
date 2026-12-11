import { useSyncExternalStore } from 'react';
import { serverLogStore } from '../lib/serverLogStore';

// Buffered server log entries; re-renders only the caller when a line arrives.
export const useServerLogs = () =>
  useSyncExternalStore(serverLogStore.subscribe, serverLogStore.getSnapshot);
