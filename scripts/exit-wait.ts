import { setTimeout as sleep } from "node:timers/promises";

const stoppable = async (ms: number, signal: AbortSignal): Promise<void> => {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "AbortError") {
      throw error;
    }
  }
};

/**
 * Waits until `done` settles, for at most `ms` milliseconds. The wait keeps the Node process alive. When `done` settles first, its timer stops at once.
 *
 * @param done - The promise that the wait watches until it settles.
 * @param ms - The maximum number of milliseconds to wait.
 */
export const within = async (
  done: Promise<unknown>,
  ms: number
): Promise<void> => {
  const timer = new AbortController();

  try {
    await Promise.race([done, stoppable(ms, timer.signal)]);
  } finally {
    timer.abort();
  }
};
