import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { apiFetch } from '../utils/api';
import { loadObjectUrl } from '../lib/object-url.js';

// An owner-only file (a full /api path; a plugin passes api.url(path)) as an object URL for an <img>,
// <video> or <audio> src, which cannot send the owner credential itself. The URL is revoked when path
// changes or the component unmounts; a new path (add ?v=<version> to refetch the same file) loads again.
//
// useOwnerObject -> { url, error, status }: status is 'idle' (path is null), 'loading', 'loaded' or 'error';
// error is the failure from loadObjectUrl (status, data, message). useOwnerObjectUrl -> just the url (null
// until loaded). failure: toast "<failure> (<status>)" when the load fails; without it a failure stays
// quiet (an optional picture that has a fallback, or a caller that shows the error itself).
export const useOwnerObject = (path, { failure } = {}) => {
  const [loaded, setLoaded] = useState({ path: null, url: null, error: null });

  useEffect(() => {
    if (!path) return undefined;
    const cleanup = loadObjectUrl(path, {
      fetch: apiFetch,
      onUrl: url => setLoaded({ path, url, error: null }),
      onError: error => {
        setLoaded({ path, url: null, error });
        if (failure) toast.error(`${failure} (${error.status ?? error.message})`);
      },
    });
    return () => {
      cleanup();
      setLoaded({ path: null, url: null, error: null });
    };
  }, [path, failure]);

  if (!path) return { url: null, error: null, status: 'idle' };
  // A result for an earlier path is never returned for this one
  if (loaded.path !== path) return { url: null, error: null, status: 'loading' };
  return loaded.error
    ? { url: null, error: loaded.error, status: 'error' }
    : { url: loaded.url, error: null, status: 'loaded' };
};

export const useOwnerObjectUrl = (path, options) => useOwnerObject(path, options).url;
