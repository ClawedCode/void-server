// Loads a file the browser cannot fetch by URL alone (an owner-only /api path: an <img>, <video> or <audio>
// src sends no Authorization header) into an object URL. Framework-free so it can be tested under Node;
// useOwnerObjectUrl (src/hooks) wires it to a component.
//
// fetch(path) must answer a Response. onUrl(url) gets the object URL once loaded; onError(error) gets a
// failure (a non-2xx answer carries error.status). Neither is called after the returned cleanup has run,
// and the cleanup revokes the URL it created.
export const loadObjectUrl = (path, { fetch, onUrl, onError, urls = URL }) => {
  let cancelled = false;
  let objectUrl = null;
  fetch(path)
    .then(res => {
      if (!res.ok)
        throw Object.assign(new Error(`Request failed (${res.status})`), { status: res.status });
      return res.blob();
    })
    .then(blob => {
      if (cancelled) return;
      objectUrl = urls.createObjectURL(blob);
      onUrl(objectUrl);
    })
    .catch(error => {
      if (!cancelled) onError?.(error);
    });
  return () => {
    cancelled = true;
    if (objectUrl) urls.revokeObjectURL(objectUrl);
  };
};
