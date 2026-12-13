// Loads a file the browser cannot fetch by URL alone (an owner-only /api path: an <img>, <video> or <audio>
// src sends no Authorization header) into an object URL. Framework-free so it can be tested under Node;
// useOwnerObjectUrl (src/hooks) wires it to a component.
//
// fetch(path) must answer a Response. onUrl(url) gets the object URL once loaded; onError(error) gets a
// failure: a non-2xx answer carries error.status and its parsed JSON body as error.data (null when it was
// not JSON), with the body's `error` as the message when there is one, like apiJson. Neither is called after the returned cleanup has run,
// and the cleanup revokes the URL it created.
export const loadObjectUrl = (path, { fetch, onUrl, onError, urls = URL }) => {
  let cancelled = false;
  let objectUrl = null;
  fetch(path)
    .then(async res => {
      if (res.ok) return res.blob();
      const data = await res.json().catch(() => null);
      throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), {
        status: res.status,
        data,
      });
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
