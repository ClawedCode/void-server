import { useSyncExternalStore } from 'react';
import { featureStore } from '../lib/featureStore';

// Current optional-feature states ({ loaded, error, features }); test one with isFeatureOn(snapshot, id).
// Layout loads them (and reloads after the owner signs in); this hook only reads.
export const useFeatures = () =>
  useSyncExternalStore(featureStore.subscribe, featureStore.getSnapshot);
