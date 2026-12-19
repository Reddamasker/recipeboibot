// Shared by the default transport only. Each fixture runs in its own process.
export const maxClock = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};
