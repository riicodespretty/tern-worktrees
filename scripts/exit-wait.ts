import { setTimeout as sleep } from 'node:timers/promises';

const stoppable = async (ms: number, signal: AbortSignal): Promise<void> => {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'AbortError') {
      throw error;
    }
  }
};

/**
 * Waits until `done` settles, for at most `ms` milliseconds. The timer keeps Node running, so a caller that waits for the exit of a child it
 * called `unref` on still runs its next statement. When `done` settles first, the timer stops at once.
 */
export const within = async (done: Promise<unknown>, ms: number): Promise<void> => {
  const timer = new AbortController();
  try {
    await Promise.race([done, stoppable(ms, timer.signal)]);
  } finally {
    timer.abort();
  }
};
