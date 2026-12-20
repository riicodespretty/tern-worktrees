import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { expandHome, pluginData } from "@/config/paths/paths.ts";
import {
  CliError,
  isJsonObject,
  isString,
  isStringList,
} from "@/core/proc/proc.ts";
import { parseRepoRef, repoKey } from "@/core/repo-ref/repo-ref.ts";
import type { GithubRepoRef } from "@/core/repo-ref/repo-ref.ts";

/** What closing a worktree tab removes: the worktree only, the worktree and its branch when merged, or the worktree and its branch. */
export type Teardown =
  | "worktree"
  | "worktree+merged-branch"
  | "worktree+branch";

/** The type of each new worktree: `auto`, a checkout when the ovnfs binary is found, else linked, or `linked`, always linked. */
export type CheckoutMode = "auto" | "linked";

/** Lists keyed by repository name with owner in lowercase: the `setup` commands, or the `rebuildable` path segments. */
export type RepoLists = Record<string, string[]>;

type Fail = (key: string, reason: string) => never;

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

type JsonObject = Record<string, JsonValue>;

interface Field<T> {
  fallback: () => T;
  read: (value: JsonValue, key: string, fail: Fail) => T;
}

type Fields = Record<string, Field<unknown>>;

type ValuesOf<F extends Fields> = {
  [K in keyof F]: ReturnType<F[K]["fallback"]>;
};

/** Each value that `teardown` of the options file accepts. */
export const TEARDOWNS: readonly Teardown[] = [
  "worktree",
  "worktree+merged-branch",
  "worktree+branch",
];

const EXPECTED_OBJECT = "expected an object";

const isObject = (value: JsonValue): value is JsonObject => isJsonObject(value);

const readFields = <F extends Fields>(
  fields: F,
  raw: JsonObject,
  prefix: string,
  fail: Fail
) => {
  const unknownKey = Object.keys(raw).find(
    (key) => !Object.hasOwn(fields, key)
  );

  if (unknownKey !== undefined) {
    fail(`${prefix}${unknownKey}`, "unknown key");
  }

  // SAFETY: each entry is the value of the field with the same key.
  return Object.fromEntries(
    Object.entries(fields).map(([key, field]) => [
      key,
      Object.hasOwn(raw, key)
        ? field.read(raw[key], `${prefix}${key}`, fail)
        : field.fallback(),
    ])
  ) as ValuesOf<F>;
};

const object = <F extends Fields>(fields: F) =>
  ({
    // SAFETY: each entry is the fallback of the field with the same key.
    fallback: () =>
      Object.fromEntries(
        Object.entries(fields).map(([key, field]) => [key, field.fallback()])
      ) as ValuesOf<F>,
    read: (value, key, fail) =>
      isObject(value)
        ? readFields(fields, value, `${key}.`, fail)
        : fail(key, EXPECTED_OBJECT),
  }) satisfies Field<ValuesOf<F>>;

const oneOf = <T extends string>(values: readonly T[], fallback: T) =>
  ({
    fallback: () => fallback,
    read: (value, key, fail) =>
      values.find((item) => item === value) ??
      fail(key, `expected one of ${values.join(", ")}`),
  }) satisfies Field<T>;

const strings = (fallback: readonly string[]) =>
  ({
    fallback: () => [...fallback],
    read: (value, key, fail) =>
      isStringList(value) ? value : fail(key, "expected an array of strings"),
  }) satisfies Field<string[]>;

const flag = (fallback: boolean) =>
  ({
    fallback: () => fallback,
    read: (value, key, fail) =>
      value === true || value === false
        ? value
        : fail(key, "expected a boolean"),
  }) satisfies Field<boolean>;

const cloneRootField: Field<string> = {
  fallback: () => expandHome("~/Developer"),
  read: (value, key, fail) => {
    if (!isString(value) || value === "") {
      return fail(key, "expected a non-empty string");
    }

    const dir = expandHome(value);

    return path.isAbsolute(dir)
      ? dir
      : fail(key, "expected an absolute path or a path that starts with ~");
  },
};

type ListRule = readonly [(list: string[]) => boolean, string][];

const NO_LISTS: RepoLists = {};

const repoLists = (rule: ListRule) =>
  ({
    fallback: () => ({ ...NO_LISTS }),
    read: (value, key, fail) => {
      if (!isObject(value)) {
        return fail(key, EXPECTED_OBJECT);
      }

      const firstName = new Map<string, string>();

      return Object.fromEntries(
        Object.entries(value).map(([name, list]) => {
          const at = `${key}.${name}`;

          const repoRef =
            parseRepoRef(name) ?? fail(at, "expected <owner>/<name>");

          if (!isStringList(list)) {
            return fail(at, rule[0][1]);
          }

          const failed = rule.find(([accepts]) => !accepts(list));

          if (failed) {
            return fail(at, failed[1]);
          }

          const refKey = repoKey(repoRef);
          const first = firstName.get(refKey);

          if (first !== undefined) {
            fail(at, `duplicates ${key}.${first}`);
          }

          firstName.set(refKey, name);

          return [refKey, list] as const;
        })
      );
    },
  }) satisfies Field<RepoLists>;

const FIELDS = {
  checkout: oneOf<CheckoutMode>(["auto", "linked"], "auto"),
  cloneRoot: cloneRootField,
  hotkeys: object({ new: strings(["cmd+shift+w"]) }),
  issueBranch: object({
    fixLabels: strings(["bug", "fix", "regression", "hotfix"]),
  }),
  pool: flag(true),
  rebuildable: repoLists([
    [
      (list) =>
        list.every(
          (segment) =>
            segment !== "" &&
            segment !== "." &&
            segment !== ".." &&
            !segment.includes("/")
        ),
      'expected an array of path segments, each not empty, without "/", and not "." or ".."',
    ],
  ]),
  setup: repoLists([
    [
      (list) => list.every((command) => command !== ""),
      "expected an array of non-empty strings",
    ],
    [
      (list) => !list.some((command) => /[\n\r]/u.test(command)),
      "expected commands without line breaks",
    ],
  ]),
  teardown: oneOf(TEARDOWNS, "worktree+merged-branch"),
};

/** The plugin settings from `config.json` in the plugin data directory. */
export type Config = ValuesOf<typeof FIELDS>;

const decode = (file: string, fail: Fail) => {
  let decoded: JsonValue;

  try {
    // SAFETY: `JSON.parse` gives a JSON value.
    decoded = JSON.parse(readFileSync(file).toString()) as JsonValue;
  } catch (error) {
    return fail(
      "(root)",
      error instanceof SyntaxError
        ? `invalid JSON: ${String(error)}`
        : `cannot read: ${String(error)}`
    );
  }

  return isObject(decoded) ? decoded : fail("(root)", EXPECTED_OBJECT);
};

/** Reads the options file with a default for each missing key. Throws `config_invalid` with `<file>: <key>: <reason>` on the first bad key. */
export const loadConfig = () => {
  const file = path.join(pluginData(), "config.json");

  const fail: Fail = (key, reason) => {
    throw new CliError("config_invalid", `${file}: ${key}: ${reason}`);
  };

  return readFields(
    FIELDS,
    existsSync(file) ? decode(file, fail) : {},
    "",
    fail
  );
};

/** The setup commands of `repoRef` in `options`, matched without case, or an empty list. */
export const setupCommands = (options: Config, repoRef: GithubRepoRef) =>
  options.setup[repoKey(repoRef)] ?? [];

/** The `rebuildable` path segments of `repoRef` in `options`, matched without case, or an empty list. */
export const rebuildableSegments = (
  options: Config,
  repoRef: GithubRepoRef | null
) => (repoRef === null ? [] : (options.rebuildable[repoKey(repoRef)] ?? []));
