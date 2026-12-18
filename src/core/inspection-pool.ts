/** The most items that {@link inspectItems} examines at the same time. */
const INSPECTIONS = 8;

/**
 * Runs `inspect` on each of `items`, at most {@link INSPECTIONS} at the same time, and gives the results in the order of `items`.
 * When an inspection rejects, the call rejects with its error.
 *
 * @param items - The items that `inspect` examines.
 * @param inspect - The function that examines one item and gives its result.
 * @returns The results of `inspect`, in the order of `items`.
 */
export const inspectItems = async <Item, Result>(
  items: readonly Item[],
  inspect: (item: Item) => Promise<Result>
): Promise<Result[]> => {
  const results: Result[] = [];
  let next = 0;

  const worker = async (): Promise<void> => {
    if (next >= items.length) {
      return;
    }

    const index = next;
    next += 1;
    results[index] = await inspect(items[index]);
    await worker();
  };

  await Promise.all(
    Array.from({ length: Math.min(INSPECTIONS, items.length) }, worker)
  );

  return results;
};
