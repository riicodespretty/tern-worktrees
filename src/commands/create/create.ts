import path from "node:path";
import { parseArgs } from "node:util";

import { sourceTarget } from "@/commands/create/place/add/add.ts";
import { placeWorktree } from "@/commands/create/place/place.ts";
import { tryOpenTab, setupLine, typeSetup } from "@/commands/create/tab.ts";
import type { CreateResult, Context, Source } from "@/commands/create/types.ts";
import { loadConfig } from "@/config/config.ts";
import { worktreeRoot } from "@/config/paths/paths.ts";
import { badArgs } from "@/core/proc/proc.ts";
import { fetchOrigin } from "@/git/git.ts";
import { requireRepoRoot } from "@/git/layout/layout.ts";
import { readOrigin } from "@/github/github.ts";
import { issueStart, recordIssue } from "@/github/issue.ts";
import { ompSettings } from "@/omp/omp.ts";
import { checkoutBackend, knownCheckouts, sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

interface Options {
  branch?: string;
  issue?: string;
  new: boolean;
  "no-tab": boolean;
  pr?: string;
  relocate: boolean;
  repo?: string;
  suggest: boolean;
}

interface CheckedOptions {
  repo: string;
  source: Source;
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    options: {
      branch: { type: "string" },
      issue: { type: "string" },
      new: { default: false, type: "boolean" },
      "no-tab": { default: false, type: "boolean" },
      pr: { type: "string" },
      relocate: { default: false, type: "boolean" },
      repo: { type: "string" },
      suggest: { default: false, type: "boolean" },
    },
  }).values;

const checkOptions = (options: Options) => {
  const { branch, pr, repo } = options;

  if (repo === undefined) {
    throw badArgs("--repo is required");
  }

  if (pr === undefined) {
    if (branch === undefined) {
      throw badArgs("pass one of --branch, --pr or --issue");
    }

    return {
      repo,
      source: { branch, isNew: options.new },
    } satisfies CheckedOptions;
  }

  if (branch !== undefined) {
    throw badArgs("pass one of --branch, --pr or --issue");
  }

  if (options.new) {
    throw badArgs("--new does not apply to --pr");
  }

  if (!/^[1-9]\d*$/u.test(pr)) {
    throw badArgs(`bad pull request number ${pr}`);
  }

  return { repo, source: { pr } } satisfies CheckedOptions;
};

/**
 * `create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]`,
 * or `create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]`:
 * creates or reuses the tern-managed worktree of a branch, an issue or a pull request, and opens or focuses its Tern tab. `--suggest` gives the issue branch and changes nothing.
 * An omp-owned worktree of the branch opens where it is, and so do the omp checkout of a same-repository pull request, on branch `pr-<n>`, and the main checkout.
 * omp clone mode, the omp setting `worktree.clone` in the repository, makes new worktrees through omp.
 * When ovnfs makes the worktrees (`checkout: "auto"` and `ovnfs` found), each new worktree is a checkout of the main checkout, and clone mode does not apply.
 *
 * @param args - The command line arguments of `create`.
 * @returns The result of `create`, or the suggested issue branch for `--suggest`.
 */
export const run = async (args: string[]) => {
  const options = parse(args);
  const config = loadConfig();
  let listing: Promise<OvnfsCheckout[]> | undefined;

  const loadCheckouts = async () => {
    listing ??= knownCheckouts(config);

    return await listing;
  };

  const start = await issueStart(options, config, loadCheckouts);

  if (start !== null && "suggestion" in start) {
    return start.suggestion;
  }

  const { repo, source } = start?.checked ?? checkOptions(options);
  const ovnfs = checkoutBackend(config);
  const checkouts = await loadCheckouts();
  const root = await requireRepoRoot(sourceDirOf(checkouts, repo));

  const [wtRoot, probe, origin] = await Promise.all([
    worktreeRoot(),
    ompSettings(root),
    readOrigin(root),
  ]);

  const fetchWarning = origin.present ? await fetchOrigin(root, true) : null;

  const warnings = [
    ...(start?.warnings ?? []),
    probe.warning,
    fetchWarning,
  ].filter((warning) => warning !== null);

  const clone = probe.settings?.clone === true ? probe.omp : null;

  const ctx: Context = {
    checkouts,
    clone,
    config,
    fetchWarning,
    origin,
    ovnfs,
    root,
    warnings,
    wtRoot,
    repoName: path.basename(root),
  };

  const target = await sourceTarget(ctx, source);
  const placed = await placeWorktree(ctx, target, options.relocate);

  const issued =
    "issue" in source
      ? await recordIssue(source, placed.path, placed.branch)
      : {};

  const tab = options["no-tab"] ? null : await tryOpenTab(ctx, placed);
  const line = setupLine(ctx, placed.status);

  const setup =
    line === null ? null : { line, typed: await typeSetup(ctx, line, tab) };

  const result: CreateResult = {
    ...placed,
    ...issued,
    repo: root,
    setup,
    tab,
    warnings: ctx.warnings,
  };

  return result;
};
