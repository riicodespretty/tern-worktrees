import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseJSON } from "confbox/json";
import { parseYAML } from "confbox/yaml";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { describe, expect, it } from "vite-plus/test";

interface MutationShard {
  mutate?: string;
  shard?: number;
}

interface MutationMatrix {
  include?: MutationShard[];
  shard?: number[];
}

interface WorkflowDocument {
  jobs?: Record<string, { strategy?: { matrix?: MutationMatrix } }>;
}

interface StrykerConfig {
  mutate?: string[];
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");

const DIRECTORY_GLOB = /^[\w./-]+(?:\/\*\.ts|\/\*\*\/\*\.ts)$/u;

const RE_EXPORT =
  /^export (?:\*|\{[^}]*\}) from (?<quote>["'])[^"']+\k<quote>;$/u;

const EMPTY_EXPORT = "export {};";

const readRepoFile = (file: string) =>
  readFileSync(path.join(ROOT, file), "utf-8");

const mutationMatrix = () =>
  parseYAML<WorkflowDocument>(readRepoFile(".github/workflows/ci.yml")).jobs
    ?.mutation?.strategy?.matrix ?? {};

const shardEntries = () => mutationMatrix().include ?? [];

const shardGlobs = () =>
  shardEntries().flatMap((entry) => (entry.mutate ?? "").split(","));

const holdsOnlyTypesOrReExports = (file: string) =>
  transpileModule(readRepoFile(file), {
    compilerOptions: {
      module: ModuleKind.ESNext,
      removeComments: true,
      target: ScriptTarget.ESNext,
    },
  })
    .outputText.split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && line !== EMPTY_EXPORT)
    .every((line) => RE_EXPORT.test(line));

const mutatedFiles = () => {
  const patterns =
    parseJSON<StrykerConfig>(readRepoFile("stryker.config.json")).mutate ?? [];

  const included = patterns.filter((glob) => !glob.startsWith("!"));

  const excluded = patterns
    .filter((glob) => glob.startsWith("!"))
    .map((glob) => glob.slice(1));

  return readdirSync(path.join(ROOT, "src"), {
    encoding: "utf-8",
    recursive: true,
  })
    .map((entry) => path.posix.join("src", entry.split(path.sep).join("/")))
    .filter(
      (file) =>
        included.some((glob) => path.matchesGlob(file, glob)) &&
        !excluded.some((glob) => path.matchesGlob(file, glob))
    )
    .toSorted();
};

describe("mutation shards of the CI workflow", () => {
  it("names only directory globs in each shard", () => {
    const globs = shardGlobs();

    expect(globs).not.toHaveLength(0);
    expect(globs.filter((glob) => !DIRECTORY_GLOB.test(glob))).toStrictEqual(
      []
    );
  });

  it("puts each mutated source file in exactly one shard, except files of only types or re-exports", () => {
    const globs = shardGlobs();
    const files = mutatedFiles();

    expect(files).not.toHaveLength(0);

    const misplaced = files
      .map((file) => ({
        file,
        shards: globs.filter((glob) => path.matchesGlob(file, glob)).length,
      }))
      .filter(({ shards }) => shards !== 1)
      .filter(({ file }) => !holdsOnlyTypesOrReExports(file));

    expect(misplaced).toStrictEqual([]);
  });

  it("lists the same shard numbers in the matrix and in its include entries", () => {
    const matrix = mutationMatrix();

    expect(matrix.shard).not.toHaveLength(0);
    expect(matrix.shard).toStrictEqual(
      shardEntries().map((entry) => entry.shard)
    );
  });
});
