import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { readTabs } from "@/commands/remove/tabs.ts";
import type { Tabs } from "@/commands/remove/tabs.ts";
import { rebuildableSegments } from "@/config/config.ts";
import type { Config } from "@/config/config.ts";
import {
  isUnder,
  realpathOfExistingPart,
  worktreeOwner,
  worktreeRoot,
} from "@/config/paths/paths.ts";
import type { WorktreeRoot } from "@/config/paths/paths.ts";
import { CliError } from "@/core/proc/proc.ts";
import { commitIfAny, gitAt, headOf, isAncestor } from "@/git/git.ts";
import {
  checkoutAt,
  linkedGitDirOf,
  linkedMainOf,
  requireCheckoutAt,
} from "@/git/layout/layout.ts";
import { isTrashName } from "@/git/worktrees/worktrees.ts";
import { readOrigin } from "@/github/github.ts";
import type { Origin } from "@/github/github.ts";
import {
  checkoutBackend,
  checkoutContaining,
  isManagedCheckout,
  listCheckouts,
  managedPrefix,
} from "@/ovnfs/ovnfs.ts";
import { readWork } from "@/worktree/work-to-lose.ts";
import type { Work } from "@/worktree/work-to-lose.ts";

/** The parsed flags of `remove` and `target`, the real path of the worktree or checkout to remove. */
export interface RemoveArgs {
  "close-busy-tabs": boolean;
  "dry-run": boolean;
  force: boolean;
  "keep-tab": boolean;
  target: string;
}

/** The managed worktree to remove: a linked worktree of the main checkout `root`, or the ovnfs checkout `name` of `root`. */
export type Located =
  | { kind: "linked"; root: string; gitDir: string | null }
  | { kind: "checkout"; root: string; bin: string; name: string };

/**
 * What `remove` reads before it changes anything. `tip` is the commit of `HEAD` of the target, and `mainTip` the commit that the branch
 * step deletes: the tip for a linked worktree, and the local branch of the same name in the main checkout for a checkout. `held` tells if
 * `HEAD` of a checkout holds `mainTip`. `base` is the default branch when local data gives it, and `merged` tells if `origin/<base>` holds the
 * tip of a checkout after the `fetch` of its own commits. It is null for a linked worktree: the runner of a linked worktree reads it during the removal.
 * `work` is null with `--force`. `locked` is the lock text of a locked linked worktree, else null.
 */
export interface RemoveFacts {
  located: Located;
  target: string;
  origin: Origin;
  branch: string | null;
  tip: string | null;
  mainTip: string | null;
  held: boolean;
  base: string | null;
  merged: boolean | null;
  fetch: { done: boolean; warning: string | null };
  locked: string | null;
  work: Work | null;
  tabs: Tabs;
  trash: Trash;
}

/**
 * The trash folder `<worktree root>/.trash`, its folders with a random UUID name, and the name of the next one. It is null when the trash
 * folder is a symbolic link, is not a folder, or cannot be read: `remove` then does not move a worktree there and does not clear it.
 */
export type Trash = { dir: string; entries: string[]; next: string } | null;

const locateLinked = async (wtRoot: WorktreeRoot, target: string) => {
  const root = linkedMainOf(target);

  if (root === null) {
    const checkout = await requireCheckoutAt(target);

    throw new CliError(
      "not_managed",
      `${target} is not the top directory of a linked worktree of ${checkout.main}`
    );
  }

  const owner = worktreeOwner(wtRoot, root, target);

  if (owner !== "tern") {
    const layout = path.join(wtRoot.dir, path.basename(root), "<slug>");
    throw new CliError(
      "not_managed",
      owner === "omp"
        ? `${target} is an omp-owned worktree, not ${layout}`
        : `${target} is not ${layout}`
    );
  }

  const located: Located = {
    gitDir: linkedGitDirOf(target),
    kind: "linked",
    root,
  };

  return located;
};

const sourceCheckout = async (source: string) => {
  const gitFolder = lstatSync(path.join(source, ".git"), {
    throwIfNoEntry: false,
  });

  return gitFolder?.isDirectory() === true
    ? { main: realpathSync(source), role: "main" }
    : await checkoutAt(source);
};

const managedCheckoutAt = async (bin: string, target: string) => {
  const all = await listCheckouts(bin);
  const checkout = checkoutContaining(all, target);

  if (checkout === null) {
    return null;
  }

  if (realpathOfExistingPart(checkout.path) !== target) {
    throw new CliError(
      "not_managed",
      `${target} is not the top directory of the checkout ${checkout.path}`
    );
  }

  const source =
    checkoutContaining(all, checkout.source) === null
      ? await sourceCheckout(checkout.source)
      : null;

  if (source?.role !== "main") {
    throw new CliError(
      "not_managed",
      `${target} is a checkout of ${checkout.source}, not of a main checkout`
    );
  }

  if (!isManagedCheckout(checkout, source.main)) {
    const layout = path.join(
      path.dirname(checkout.path),
      managedPrefix(source.main)
    );

    throw new CliError("not_managed", `${target} is not ${layout}<slug>`);
  }

  const located: Located = {
    bin,
    kind: "checkout",
    name: checkout.name,
    root: source.main,
  };

  return located;
};

const locate = async (config: Config, wtRoot: WorktreeRoot, target: string) => {
  if (isUnder(target, wtRoot.dir)) {
    return await locateLinked(wtRoot, target);
  }

  const bin = checkoutBackend(config);
  const managed = bin === null ? null : await managedCheckoutAt(bin, target);

  if (managed === null) {
    throw new CliError("not_managed", `${target} is not under ${wtRoot.dir}`);
  }

  return managed;
};

const localBase = async (root: Promise<string>, origin: Promise<Origin>) => {
  const main = await root;

  const [head, current, { github }] = await Promise.all([
    gitAt(main).run(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
    gitAt(main).run(["branch", "--show-current"]),
    origin,
  ]);

  if (head.status === 0) {
    return head.stdout.trim().slice("origin/".length);
  }

  return github === null && current.status === 0 ? current.stdout.trim() : null;
};

const trashOf = (wtRoot: WorktreeRoot) => {
  const dir = path.join(realpathOfExistingPart(wtRoot.dir), ".trash");
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  const trash: Trash = { dir, entries: [], next: path.join(dir, randomUUID()) };

  if (!stat) {
    return trash;
  }

  try {
    trash.entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isTrashName(entry.name))
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return null;
  }

  return stat.isDirectory() ? trash : null;
};

const lockOf = (gitDir: string | null) => {
  try {
    return gitDir === null
      ? null
      : readFileSync(path.join(gitDir, "locked"), "utf-8");
  } catch {
    return null;
  }
};

const settled = <T>(result: PromiseSettledResult<T>) => {
  if (result.status === "rejected") {
    throw result.reason;
  }

  return result.value;
};

/**
 * Reads the {@link RemoveFacts} of `args.target`, with each read started at the same time: the reads of the target alone start while it
 * finds the main checkout, as a target in the worktree root can only be a linked worktree and each other target a checkout. It throws
 * `not_managed` and `not_a_repo` for a target that is not a managed worktree first, then a read error with the tabs first.
 * Only the work of a checkout fetches, once its main checkout is known, and not in a dry run: a dry run reads the remote branches as they are.
 */
export const gatherRemove = async (args: RemoveArgs, config: Config) => {
  const wtRoot = await worktreeRoot();
  const { target } = args;
  const kind = isUnder(target, wtRoot.dir) ? "linked" : "checkout";
  const locating = locate(config, wtRoot, target);
  const root = locating.then((found) => found.root);
  const online = !args["dry-run"];
  const origin = root.then(readOrigin);
  const head = headOf(target);
  const branch = head.then(({ branch: name }) => name);
  const tip = head.then(({ commit }) => commit);

  const work = args.force
    ? null
    : readWork(
        target,
        { removing: kind },
        root,
        origin.then(({ github }) => rebuildableSegments(config, github)),
        online
      );

  const fetched = kind === "checkout" && work !== null && online;

  const base =
    config.teardown === "worktree+merged-branch"
      ? localBase(root, origin)
      : null;

  const mainTip =
    kind === "linked"
      ? tip
      : Promise.all([branch, root]).then(async ([name, main]) =>
          name === null ? null : await commitIfAny(main, `refs/heads/${name}`)
        );

  const held =
    kind === "checkout" && config.teardown !== "worktree"
      ? mainTip.then(
          async (commit) =>
            commit !== null && (await isAncestor(target, commit, "HEAD"))
        )
      : false;

  const merged =
    kind === "linked"
      ? null
      : Promise.all([held, base, tip, work]).then(
          async ([holds, name, commit]) =>
            holds &&
            name !== null &&
            commit !== null &&
            (await isAncestor(target, commit, `origin/${name}`))
        );

  const reads = Promise.allSettled([
    readTabs(target, args["keep-tab"], args["close-busy-tabs"]),
    Promise.all([origin, branch, tip, mainTip, held, base, merged, work]),
  ]);

  const located = await locating;
  const [tabs, rest] = await reads;
  const read = settled(tabs);

  const [
    found,
    branchName,
    tipCommit,
    mainCommit,
    holds,
    baseName,
    inBase,
    worked,
  ] = settled(rest);

  const facts: RemoveFacts = {
    located,
    target,
    base: baseName,
    branch: branchName,
    fetch: { done: fetched, warning: worked?.fetchWarning ?? null },
    held: holds,
    locked: lockOf(located.kind === "linked" ? located.gitDir : null),
    mainTip: mainCommit,
    merged: inBase,
    origin: found,
    tabs: read,
    tip: tipCommit,
    trash: trashOf(wtRoot),
    work: worked,
  };

  return facts;
};
