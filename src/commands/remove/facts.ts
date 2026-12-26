import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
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
import { CliError, allDone } from "@/core/proc/proc.ts";
import { commitIfAny, gitAt, headOf, isAncestor } from "@/git/git.ts";
import {
  checkoutAt,
  linkedOf,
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
  | { kind: "linked"; root: string; gitDir: string }
  | { kind: "checkout"; root: string; bin: string; name: string };

/**
 * What `remove` reads before it changes anything. `tip` is the `HEAD` commit of the target. `mainTip` is the commit of the
 * branch that the branch step deletes: the tip for a linked worktree, or the local branch of the same name in the main checkout
 * for a checkout. `held` is true when `HEAD` contains `mainTip`, which is always the case for a linked worktree.
 *
 * `base` is the default branch if `origin/HEAD` names it. `merged` is true when `held` is true and `origin/<base>` contains the
 * tip. For a checkout, `merged` is read after the `fetch` for its own commits. A dry run does not read `merged` and leaves it
 * false. `work` is null with `--force`. `locked` is the lock text of a locked linked worktree, else null.
 *
 * The teardown policy limits these reads. For a checkout with the policy `worktree`, `held` is false because it is not read.
 * `base` is null and `merged` is false unless the policy is `worktree+merged-branch`.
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
  merged: boolean;
  fetch: { done: boolean; warning: string | null };
  locked: string | null;
  work: Work | null;
  tabs: Tabs;
  trash: Trash;
}

/**
 * The trash folder `<worktree root>/.trash`. `entries` lists its folders that have a random UUID as their name. `age` is the
 * number of milliseconds since the last status change of the folder, and a move into the trash folder counts as such a change.
 * `next` is the path for the next entry. The value is null when the trash folder is a symbolic link, is not a folder, or cannot
 * be read. In that case, `remove` neither moves a worktree there nor clears the trash folder.
 */
export type Trash = {
  dir: string;
  entries: { path: string; age: number }[];
  next: string;
} | null;

const locateLinked = async (wtRoot: WorktreeRoot, target: string) => {
  const linked = linkedOf(target);

  if (linked === null) {
    const checkout = await requireCheckoutAt(target);

    throw new CliError(
      "not_managed",
      `${target} is not the top directory of a linked worktree of ${checkout.main}`
    );
  }

  const root = linked.main;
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
    gitDir: linked.gitDir,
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

const localBase = async (root: Promise<string>) => {
  const head = await gitAt(await root).run([
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);

  return head.status === 0 ? head.stdout.trim().slice("origin/".length) : null;
};

const trashOf = (wtRoot: WorktreeRoot) => {
  const dir = path.join(realpathOfExistingPart(wtRoot.dir), ".trash");
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  const now = Date.now();

  try {
    const listed =
      stat?.isDirectory() === true
        ? readdirSync(dir, { withFileTypes: true })
        : [];

    const entries = listed
      .filter((entry) => entry.isDirectory() && isTrashName(entry.name))
      .map((entry) => {
        const at = path.join(dir, entry.name);

        return { age: now - lstatSync(at).ctimeMs, path: at };
      });

    const trash: Trash = { dir, entries, next: path.join(dir, randomUUID()) };

    return stat && !stat.isDirectory() ? null : trash;
  } catch {
    return null;
  }
};

const lockOf = (gitDir: string) => {
  const file = path.join(gitDir, "locked");

  return existsSync(file) ? readFileSync(file, "utf-8") : null;
};

/**
 * Reads the {@link RemoveFacts} of `args.target`, and starts all reads at the same time. Reads that need only the target start
 * while it is still looking for the main checkout. This is possible because a target in the worktree root can only be a linked
 * worktree, and any other target can only be a checkout.
 *
 * If the target is not a managed worktree, `not_managed` or `not_a_repo` is thrown before any read error. Among the read
 * errors, an error from the tabs comes first. Before it throws, it waits for every read that started, so that no git process
 * outlives `remove`.
 *
 * Only the read of the work of a checkout fetches, once the main checkout is known. A dry run does not fetch, and reads the
 * remote branches as they are.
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
        kind,
        root,
        origin.then(({ github }) => rebuildableSegments(config, github)),
        online ? undefined : "offline"
      );

  const fetched = kind === "checkout" && work !== null && online;

  const base =
    config.teardown === "worktree+merged-branch" ? localBase(root) : null;

  const mainTip =
    kind === "linked"
      ? tip
      : Promise.all([branch, root]).then(async ([name, main]) =>
          name === null ? null : await commitIfAny(main, `refs/heads/${name}`)
        );

  const held =
    kind === "linked" ||
    (config.teardown !== "worktree" &&
      mainTip.then(
        async (commit) =>
          commit !== null && (await isAncestor(target, commit, "HEAD"))
      ));

  const merged =
    online &&
    Promise.all([held, base, tip, work]).then(
      async ([holds, name, commit]) =>
        holds &&
        name !== null &&
        commit !== null &&
        (await isAncestor(target, commit, `origin/${name}`))
    );

  const [
    located,
    read,
    found,
    branchName,
    tipCommit,
    mainCommit,
    holds,
    baseName,
    inBase,
    worked,
  ] = await allDone([
    locating,
    readTabs(target, args["keep-tab"], args["close-busy-tabs"]),
    origin,
    branch,
    tip,
    mainTip,
    held,
    base,
    merged,
    work,
  ]);

  const facts: RemoveFacts = {
    located,
    target,
    base: baseName,
    branch: branchName,
    fetch: { done: fetched, warning: worked?.fetchWarning ?? null },
    held: holds,
    locked: located.kind === "linked" ? lockOf(located.gitDir) : null,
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
