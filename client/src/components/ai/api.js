// Fetch helpers for /api/ai/*. Never throw: failures come back as { success: false, error, httpStatus }.

export const LOOPBACK_MESSAGE = 'Open void-server on this computer to do this';

const parse = async res => {
  const data = await res.json().catch(() => ({}));
  return { ...data, httpStatus: res.status };
};

const networkError = () => ({ success: false, error: 'Network error', httpStatus: 0 });

// eslint-disable-next-line no-restricted-globals -- returns the HTTP status with the body
export const getJson = url => fetch(url).then(parse, networkError);

export const sendJson = (url, method, body) =>
  // eslint-disable-next-line no-restricted-globals -- returns the HTTP status with the body
  fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(parse, networkError);

// Message to toast for a failed response; 403 means a loopback-only route was called remotely.
export const errorMessage = (data, fallback = 'Request failed') =>
  data?.httpStatus === 403 ? LOOPBACK_MESSAGE : data?.error || fallback;
