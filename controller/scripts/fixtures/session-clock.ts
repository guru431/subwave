import { after, mock } from 'node:test';
import { setTimeout } from 'node:timers/promises';

// Keep real I/O polling independent of the session's debounced disk writes.
export const pollDelay = setTimeout;

export function freezeSessionClock() {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 0, 15, 10, 50) });
  after(() => mock.timers.reset());
  return mock.timers;
}
