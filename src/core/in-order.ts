/** Runs `run` on each of `items`, one at a time and in order. The first rejection stops the run and is passed to the caller. */
export const inOrder = async <T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>
) => {
  if (items.length > 0) {
    await run(items[0]);
    await inOrder(items.slice(1), run);
  }
};
