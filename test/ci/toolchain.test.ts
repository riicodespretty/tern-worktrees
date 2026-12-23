import vitePlus from "vite-plus/package.json" with { type: "json" };
import { describe, expect, it } from "vite-plus/test";

import manifest from "../../package.json" with { type: "json" };

describe("package.json", () => {
  it("has the versions that vite-plus uses", () => {
    const { oxfmt, oxlint, vite, vitest } = vitePlus.dependencies;

    expect(manifest).toMatchObject({
      devDependencies: {
        "@vitest/coverage-v8": vitest,
        oxfmt: oxfmt.replace("=", ""),
        oxlint: oxlint.replace("=", ""),
        "vite-plus": vitePlus.version,
        vite,
        vitest,
      },
      overrides: { vite, vitest },
    });
  });
});
