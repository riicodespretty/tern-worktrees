import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useHome } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { CliError, isExecutableFile } from "@/core/proc/proc.ts";
import {
  findExecutable,
  findOmp,
  ompSettings,
  ompWorktreeAdd,
} from "@/omp/omp.ts";

describe("omp", () => {
  const user = useHome();

  it("finds an executable file from its env var, else in the absolute folders of PATH", () => {
    const bin = path.join(user.home, "bin");
    const omp = path.join(bin, "omp");
    mkdirSync(path.join(bin, "dir"), { recursive: true });
    writeFileSync(omp, "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "plain"), "");
    symlinkSync(omp, path.join(bin, "link"));
    vi.stubEnv("TERN_WT_OMP", path.join(bin, "link"));
    vi.stubEnv("PATH", ["relative", "/nowhere", bin].join(path.delimiter));

    expect(findOmp()).toBe(path.join(bin, "link"));

    vi.stubEnv("TERN_WT_OMP", "");
    vi.stubEnv("X_TOOL", undefined);

    expect([findOmp(), findExecutable("X_TOOL", "omp")]).toStrictEqual([
      omp,
      omp,
    ]);
    expect([
      findExecutable("X_TOOL", "plain"),
      findExecutable("X_TOOL", "dir"),
      isExecutableFile(path.join(bin, "missing")),
    ]).toStrictEqual([null, null, false]);

    vi.stubEnv("PATH", path.relative(process.cwd(), bin));

    expect(findOmp()).toBeNull();

    vi.stubEnv("PATH", undefined);

    expect(findOmp()).toBeNull();
  });

  it.each([
    [
      '{"worktree.base":{"value":"/b"},"worktree.clone":{"value":true}}',
      "/b",
      true,
    ],
    [
      '{"worktree.base":{"value":3},"worktree.clone":{"value":"true"}}',
      null,
      false,
    ],
    ['{"worktree.base":null,"worktree.clone":null}', null, false],
    ["{}", null, false],
  ])(
    "reads the omp settings of %s in the folder",
    async (stdout, base, clone) => {
      const omp = fakeTool("omp", () => ({ stdout }));

      await expect(ompSettings(user.home)).resolves.toStrictEqual({
        omp: process.env.TERN_WT_OMP,
        settings: { base, clone },
        warning: null,
      });
      expect(omp.cwds).toStrictEqual([user.home]);
    }
  );

  it("adds a worktree with omp and gives its stderr lines as warnings, or throws git_failed", async () => {
    const answers = [
      { stderr: " clone fell back \n\nother\n" },
      { status: 4, stderr: "bad\n" },
      { status: 4 },
    ];

    const omp = fakeTool("omp", () => answers.shift() ?? {});
    const bin = process.env.TERN_WT_OMP ?? "";

    await expect(ompWorktreeAdd(bin, "/r", ["b"])).resolves.toStrictEqual([
      "omp: clone fell back",
      "omp: other",
    ]);
    await expect(ompWorktreeAdd(bin, "/r", [])).rejects.toStrictEqual(
      new CliError("git_failed", "bad")
    );
    await expect(ompWorktreeAdd(bin, "/r", [])).rejects.toStrictEqual(
      new CliError("git_failed", "omp worktree add exited 4")
    );
    expect(omp.calls[0]).toStrictEqual([
      "worktree",
      "add",
      "-q",
      "-C",
      "/r",
      "b",
    ]);
  });
});
