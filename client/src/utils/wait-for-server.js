// Polls the server's /health endpoint after an update and calls onReady once the restarted
// server answers: either the server was seen down since polling began, or it reports a
// version other than fromVersion (the update script keeps the old server up while it builds).
// Fetch failures are expected while the server restarts and only mean "try again".
// Returns a stop function.
export const waitForServer = ({ onReady, fromVersion, interval = 2000, url = '/health' }) => {
  let stopped = false;
  let sawDown = false;
  let timer = null;

  const check = async () => {
    const health = await fetch(url, { cache: 'no-store' })
      .then(res => (res.ok ? res.json() : null))
      .catch(() => null);
    if (stopped) return;
    if (!health) {
      sawDown = true;
    } else if (sawDown || health.version !== fromVersion) {
      stopped = true;
      onReady();
      return;
    }
    timer = setTimeout(check, interval);
  };

  timer = setTimeout(check, interval);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
};
