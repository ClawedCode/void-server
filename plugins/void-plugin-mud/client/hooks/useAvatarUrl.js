import { useState, useEffect } from 'react';
import { apiFetch } from '@void/utils/api';

// Object URL for a player's avatar. The endpoint needs the owner key, so a plain <img src> would 401;
// `version` (e.g. updatedAt) re-fetches after an upload.
export default function useAvatarUrl(playerId, hasAvatar, version) {
  const [url, setUrl] = useState(null);

  useEffect(() => {
    if (!playerId || !hasAvatar) {
      setUrl(null);
      return undefined;
    }
    let cancelled = false;
    let objectUrl = null;
    apiFetch(`/api/mud/players/${encodeURIComponent(playerId)}/avatar?v=${encodeURIComponent(version || '')}`)
      .then(res => (res.ok ? res.blob() : null))
      .then(blob => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [playerId, hasAvatar, version]);

  return url;
}
