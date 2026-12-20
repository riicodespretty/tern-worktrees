import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import {
  findExecutable,
  findOmp,
  isExecutableFile,
  ompSettings,
  ompWorktreeAdd,
} from "@/omp/omp.ts";

describe("omp", () => {
  const repo = useRepo("plain");

  const makeBin = () => {
    const bin = path.join(repo.home, "bin");
    mkdirSync(path.join(bin, "dir"), { recursive: true });
    writeFileSync(path.join(bin, "tool"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "plain"), "");
    symlinkSync(path.join(bin, "tool"), path.join(bin, "link"));

    return bin;
  };

  it("tells an executable file, or a link to one", () => {
    const bin = makeBin();
    expect(
      ["tool", "link", "plain", "dir", "missing"].map((name) =>
        isExecutableFile(path.join(bin, name))
      )
    ).toStrictEqual([true, true, false, false, false]);
  });

  it("finds an executable file from its env var, else in the absolute folders of PATH", () => {
    const bin = makeBin();
    vi.stubEnv("X_TOOL", path.join(bin, "link"));
    vi.stubEnv("PATH", ["relative", "/nowhere", bin].join(path.delimiter));
    expect(findExecutable("X_TOOL", "tool")).toBe(path.join(bin, "link"));
    vi.stubEnv("X_TOOL", "");
    expect(findExecutable("X_TOOL", "tool")).toBe(path.join(bin, "tool"));
    expect(findExecutable("X_TOOL", "plain")).toBeNull();
    vi.stubEnv("PATH", path.relative(process.cwd(), bin));
    expect(findExecutable("X_TOOL", "tool")).toBeNull();
    vi.stubEnv("PATH", undefined);
    expect([findExecutable("X_TOOL", "tool"), findOmp()]).toStrictEqual([
      null,
      null,
    ]);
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
      await expect(ompSettings(repo.root)).resolves.toStrictEqual({
        omp: process.env.TERN_WT_OMP,
        settings: { base, clone },
        warning: null,
      });
      expect(omp.cwds).toStrictEqual([repo.root]);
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
