import { describe, expect, it } from "vite-plus/test";

import { inspectItems } from "../src/inspection-pool.ts";

describe(inspectItems, () => {
  it("inspects at most eight items at the same time and gives the results in input order", async () => {
    const items = Array.from({ length: 37 }, (_, index) => index);
    let active = 0;
    let peak = 0;

    const result = await inspectItems(items, async (index) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;

      return `item-${index}`;
    });

    expect(result).toStrictEqual(items.map((index) => `item-${index}`));
    expect(peak).toBe(8);
    expect(active).toBe(0);
  });

  it("gives an empty list and inspects nothing for no items", async () => {
    let inspected = false;

    const result = await inspectItems([], async () => {
      inspected = true;
      await Promise.resolve();
    });

    expect(result).toStrictEqual([]);
    expect(inspected).toBeFalsy();
  });

  it("rejects with the error of an inspection that rejects", async () => {
    await expect(
      inspectItems([1], async () => {
        await Promise.resolve();
        throw new Error("inspection failed");
      })
    ).rejects.toThrow("inspection failed");
  });
});
