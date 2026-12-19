// Preload only in isolated child processes with mocked MAX delivery.
// Neither global timers, business time nor the production image is modified.
import { maxClock } from '../../src/max-clock.js';

let elapsed = 0;
maxClock.now = () => elapsed;
maxClock.sleep = async ms => {
  if (!Number.isFinite(ms) || ms < 0 || ms > 550) throw new Error('Invalid MAX wait');
  elapsed += ms;
};
