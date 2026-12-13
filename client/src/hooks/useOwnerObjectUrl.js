import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { apiFetch } from '../utils/api';
import { loadObjectUrl } from '../lib/object-url.js';

// An owner-only file (a full /api path; a plugin passes api.url(path)) as an object URL for an <img>,
// <video> or <audio> src, which cannot send the owner credential itself. null while path is null, while it
// loads and after a failure; the URL is revoked when path changes or the component unmounts.
// failure: toast "<failure> (<status>)" when the load fails; without it a failure stays quiet (an optional
// picture that has a fallback).
export const useOwnerObjectUrl = (path, { failure } = {}) => {
  const [loaded, setLoaded] = useState({ path: null, url: null });

  useEffect(() => {
    if (!path) return undefined;
    const cleanup = loadObjectUrl(path, {
      fetch: apiFetch,
      onUrl: url => setLoaded({ path, url }),
      onError: error => {
        if (failure) toast.error(`${failure} (${error.status ?? error.message})`);
      },
    });
    return () => {
      cleanup();
      setLoaded({ path: null, url: null });
    };
  }, [path, failure]);

  // A URL loaded for an earlier path is never returned for this one.
  return path && loaded.path === path ? loaded.url : null;
};
