import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { expandHome, pluginData } from "@/config/paths.ts";
import { isJsonObject, isString, isStringList } from "@/core/json.ts";
import { CliError } from "@/core/proc.ts";
import { parseRepoRef, repoKey } from "@/core/repo-ref.ts";
import type { GithubRepoRef } from "@/core/repo-ref.ts";

/** What closing a worktree tab removes: the worktree only, the worktree and its branch when merged, or the worktree and its branch. */
export type Teardown =
  | "worktree"
  | "worktree+merged-branch"
  | "worktree+branch";

/** The type of each new worktree that `create` makes: `auto`, a checkout when the ovnfs binary is found, else a linked worktree, or `linked`, always a linked worktree. */
export type CheckoutMode = "auto" | "linked";

/** Lists keyed by repository name with owner in lowercase: the `setup` commands, or the `rebuildable` path segments. */
export type RepoLists = Record<string, string[]>;

/** The plugin settings from `config.json` in the plugin data directory. */
export interface Config {
  checkout: CheckoutMode;
  teardown: Teardown;
  cloneRoot: string;
  hotkeys: { new: string[] };
  issueBranch: { fixLabels: string[] };
  rebuildable: RepoLists;
  setup: RepoLists;
}

/** Each value that `teardown` of the options file accepts. */
export const TEARDOWNS: readonly Teardown[] = [
  "worktree",
  "worktree+merged-branch",
  "worktree+branch",
];

const CHECKOUT_MODES: readonly CheckoutMode[] = ["auto", "linked"];

const DEFAULT_NEW_TAB_HOTKEYS: readonly string[] = ["cmd+shift+w"];

const DEFAULT_FIX_LABELS: readonly string[] = [
  "bug",
  "fix",
  "regression",
  "hotfix",
];

const EXPECTED_OBJECT = "expected an object";

type Fail = (key: string, reason: string) => never;

interface RawOptions {
  checkout?: unknown;
  teardown?: unknown;
  cloneRoot?: unknown;
  hotkeys?: unknown;
  issueBranch?: unknown;
  rebuildable?: unknown;
  setup?: unknown;
}

interface RawHotkeys {
  new?: unknown;
}

interface RawIssueBranch {
  fixLabels?: unknown;
}

const isCommandList = (value: unknown): value is string[] =>
  isStringList(value) && value.every((command) => command !== "");

const rejectUnknownKeys = (
  keys: string[],
  known: readonly string[],
  prefix: string,
  fail: Fail
): void => {
  const unknownKey = keys.find((key) => !known.includes(key));

  if (unknownKey !== undefined) {
    fail(`${prefix}${unknownKey}`, "unknown key");
  }
};

const readTeardown = (raw: RawOptions, fail: Fail): Teardown => {
  if (!("teardown" in raw)) {
    return "worktree+merged-branch";
  }

  return (
    TEARDOWNS.find((teardown) => teardown === raw.teardown) ??
    fail("teardown", `expected one of ${TEARDOWNS.join(", ")}`)
  );
};

const readCheckout = (raw: RawOptions, fail: Fail): CheckoutMode => {
  if (!("checkout" in raw)) {
    return "auto";
  }

  return (
    CHECKOUT_MODES.find((mode) => mode === raw.checkout) ??
    fail("checkout", `expected one of ${CHECKOUT_MODES.join(", ")}`)
  );
};

const readCloneRoot = (raw: RawOptions, fail: Fail): string => {
  if (!("cloneRoot" in raw)) {
    return expandHome("~/Developer");
  }

  if (!isString(raw.cloneRoot) || raw.cloneRoot === "") {
    return fail("cloneRoot", "expected a non-empty string");
  }

  const cloneRoot = expandHome(raw.cloneRoot);

  return path.isAbsolute(cloneRoot)
    ? cloneRoot
    : fail(
        "cloneRoot",
        "expected an absolute path or a path that starts with ~"
      );
};

const readNewTabHotkeys = (raw: RawOptions, fail: Fail): string[] => {
  if (!("hotkeys" in raw)) {
    return [...DEFAULT_NEW_TAB_HOTKEYS];
  }

  if (!isJsonObject(raw.hotkeys)) {
    return fail("hotkeys", EXPECTED_OBJECT);
  }

  rejectUnknownKeys(Object.keys(raw.hotkeys), ["new"], "hotkeys.", fail);
  const hotkeys: RawHotkeys = raw.hotkeys;

  if (!("new" in hotkeys)) {
    return [...DEFAULT_NEW_TAB_HOTKEYS];
  }

  return isStringList(hotkeys.new)
    ? hotkeys.new
    : fail("hotkeys.new", "expected an array of strings");
};

const readIssueBranch = (
  raw: RawOptions,
  fail: Fail
): Config["issueBranch"] => {
  if (!("issueBranch" in raw)) {
    return { fixLabels: [...DEFAULT_FIX_LABELS] };
  }

  if (!isJsonObject(raw.issueBranch)) {
    return fail("issueBranch", EXPECTED_OBJECT);
  }

  rejectUnknownKeys(
    Object.keys(raw.issueBranch),
    ["fixLabels"],
    "issueBranch.",
    fail
  );
  const issueBranch: RawIssueBranch = raw.issueBranch;

  if (!("fixLabels" in issueBranch)) {
    return { fixLabels: [...DEFAULT_FIX_LABELS] };
  }

  return isStringList(issueBranch.fixLabels)
    ? { fixLabels: issueBranch.fixLabels }
    : fail("issueBranch.fixLabels", "expected an array of strings");
};

/** One check of the list of one repository in the options file: the lists that it accepts, and the error for each other value. */
interface ListCheck {
  accepts: (list: unknown) => list is string[];
  reason: string;
}

/** How the options file checks the list of one repository: each check in order. The error is the text of the first check that fails. */
type ListRule = readonly ListCheck[];

const readRepoLists = (
  raw: RawOptions,
  key: "rebuildable" | "setup",
  rule: ListRule,
  fail: Fail
): RepoLists => {
  if (!(key in raw)) {
    return {};
  }

  const value = raw[key];

  if (!isJsonObject(value)) {
    return fail(key, EXPECTED_OBJECT);
  }

  const firstKeyByRepoKey = new Map<string, string>();

  return Object.fromEntries(
    Object.entries(value).map(([name, list]) => {
      const repoRef =
        parseRepoRef(name) ?? fail(`${key}.${name}`, "expected <owner>/<name>");

      const failed = rule.find((check) => !check.accepts(list));

      if (failed) {
        return fail(`${key}.${name}`, failed.reason);
      }

      const refKey = repoKey(repoRef);
      const firstKey = firstKeyByRepoKey.get(refKey);

      if (firstKey !== undefined) {
        fail(`${key}.${name}`, `duplicates ${key}.${firstKey}`);
      }

      firstKeyByRepoKey.set(refKey, name);

      // SAFETY: each check of `rule` accepted `list`, and a check accepts only a list of strings.
      return [refKey, list as string[]] as const;
    })
  );
};

const isSingleLineCommandList = (value: unknown): value is string[] =>
  isCommandList(value) && !value.some((command) => /[\n\r]/u.test(command));

const SETUP_RULE: ListRule = [
  { accepts: isCommandList, reason: "expected an array of non-empty strings" },
  {
    accepts: isSingleLineCommandList,
    reason: "expected commands without line breaks",
  },
];

const isSegmentList = (value: unknown): value is string[] =>
  isStringList(value) &&
  value.every(
    (segment) =>
      segment !== "" &&
      segment !== "." &&
      segment !== ".." &&
      !segment.includes("/")
  );

const REBUILDABLE_RULE: ListRule = [
  {
    accepts: isSegmentList,
    reason:
      'expected an array of path segments, each not empty, without "/", and not "." or ".."',
  },
];

const decode = (file: string, fail: Fail): RawOptions => {
  let decoded: unknown;

  try {
    decoded = JSON.parse(readFileSync(file).toString());
  } catch (error) {
    return fail(
      "(root)",
      error instanceof SyntaxError
        ? `invalid JSON: ${String(error)}`
        : `cannot read: ${String(error)}`
    );
  }

  return isJsonObject(decoded) ? decoded : fail("(root)", EXPECTED_OBJECT);
};

/**
 * Reads the options file. A missing file gives the defaults, and each key in the file replaces its default.
 * Throws `config_invalid` on a file it cannot read, invalid JSON, an unknown key or an incorrect value.
 *
 * @returns The plugin settings from the options file, with the defaults for each missing key.
 */
export const loadConfig = (): Config => {
  const file = path.join(pluginData(), "config.json");

  const fail: Fail = (key, reason) => {
    throw new CliError("config_invalid", `${file}: ${key}: ${reason}`);
  };

  const raw = existsSync(file) ? decode(file, fail) : {};
  rejectUnknownKeys(
    Object.keys(raw),
    [
      "checkout",
      "teardown",
      "cloneRoot",
      "hotkeys",
      "issueBranch",
      "rebuildable",
      "setup",
    ],
    "",
    fail
  );

  return {
    checkout: readCheckout(raw, fail),
    cloneRoot: readCloneRoot(raw, fail),
    hotkeys: { new: readNewTabHotkeys(raw, fail) },
    issueBranch: readIssueBranch(raw, fail),
    rebuildable: readRepoLists(raw, "rebuildable", REBUILDABLE_RULE, fail),
    setup: readRepoLists(raw, "setup", SETUP_RULE, fail),
    teardown: readTeardown(raw, fail),
  };
};

/**
 * The setup commands that the options file `options` lists for the name with owner of `repoRef`.
 * The match ignores the difference between uppercase and lowercase letters. It gives an empty list when `options` lists no commands for `repoRef`.
 *
 * @param options - The plugin settings from the options file.
 * @param repoRef - The GitHub owner and name of the repository.
 * @returns The setup commands for the repository, or an empty list when the options file lists none.
 */
export const setupCommands = (
  options: Config,
  repoRef: GithubRepoRef
): string[] => options.setup[repoKey(repoRef)] ?? [];

/**
 * The path segments that the options file `options` adds to the built-in `REBUILDABLE` list for the repository with the GitHub owner and name
 * `repoRef`. The match ignores the difference between uppercase and lowercase letters. Empty when `repoRef` is null or the file lists none.
 *
 * @param options - The plugin settings from the options file.
 * @param repoRef - The GitHub owner and name of the repository, or null when the repository has no GitHub name.
 * @returns The `rebuildable` path segments of the repository, or an empty list when the options file has none.
 */
export const rebuildableSegments = (
  options: Config,
  repoRef: GithubRepoRef | null
): string[] =>
  repoRef === null ? [] : (options.rebuildable[repoKey(repoRef)] ?? []);
