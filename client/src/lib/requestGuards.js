// Guards for the requests a component sends, kept plain so node --test can import them.

// One at a time: run(fn) calls fn unless an earlier call has not settled yet, and resolves fn's result, or undefined
// for a call it skipped. Set synchronously, so a fast double click cannot send two requests.
export const singleFlight = () => {
  let running = false;
  return {
    get busy() {
      return running;
    },
    run: fn => {
      if (running) return Promise.resolve(undefined);
      running = true;
      return Promise.resolve()
        .then(fn)
        .finally(() => {
          running = false;
        });
    },
  };
};

// Only the latest answer counts: begin() hands out a token for a request, and isCurrent(token) stays true until
// begin() is called again or invalidate() is (the view closed or moved on), so a slow answer to an older request
// is ignored instead of replacing a newer one.
export const latestOnly = () => {
  let current = 0;
  return {
    begin: () => {
      current += 1;
      return current;
    },
    isCurrent: token => token === current,
    invalidate: () => {
      current += 1;
    },
  };
};
