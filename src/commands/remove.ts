import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, rebuildableSegments } from '../config.ts';
import type { Config, Teardown } from '../config.ts';
import { currentBranch, fetchOrigin, gitMust, gitRun, isAncestor, requireCheckoutAt } from '../git.ts';
import { defaultBranch, listPullRequests, readOrigin } from '../github.ts';
import type { Origin } from '../github.ts';
import { envVar, isUnder, worktreeOwner, worktreeRoot } from '../paths.ts';
import { CliError, run as runProcess } from '../proc.ts';
import type { GithubRepoRef } from '../repo-ref.ts';
import { blocksUnder, close, ls, parkedUnder, processOf } from '../tern.ts';
import type { BusyBlock, TernBlock, TernListing, TernProcess, TernProcessSnapshot, TernSession, TernTab } from '../tern.ts';
import { guardWorkToLose } from '../work-to-lose.ts';

/** Why `remove` kept the branch: the teardown policy `worktree`, a branch that is not merged (also when the merge check failed), or a failed `git branch -D`. */
export type BranchKept = 'not_deleted' | 'not_merged' | 'policy';

/** The output of `remove`. `repo` is the main checkout of the removed worktree. `branchKept` is null when `remove` deleted the branch, and for a detached `HEAD`. */
export interface RemoveResult {
  removed: string;
  repo: string;
  branch: string | null;
  branchDeleted: boolean;
  branchKept: BranchKept | null;
  closedBlocks: number[];
  warnings: string[];
}

interface Options {
  'close-busy-tabs': boolean;
  'force': boolean;
  'keep-tab': boolean;
  'target': string;
}

interface Context {
  origin: Origin;
  root: string;
  target: string;
  warnings: string[];
}

/** A block in the worktree, with its tab and its session. A parked pane has neither. */
interface WorktreeBlock {
  block: TernBlock;
  tab: TernTab | null;
  session: TernSession | null;
}

const parse = (args: string[]): Options => {
  const parsed = parseArgs({
    allowPositionals: true,
    args,
    options: { 'close-busy-tabs': { default: false, type: 'boolean' }, 'force': { default: false, type: 'boolean' }, 'keep-tab': { default: false, type: 'boolean' } },
  });
  const [target, ...rest] = parsed.positionals;
  if (target === undefined || rest.length > 0) {
    throw new CliError('bad_args', 'remove needs one <path>');
  }
  const resolved = path.resolve(target);
  return { ...parsed.values, target: existsSync(resolved) ? realpathSync(resolved) : resolved };
};

const warnOnCliError = async <T>(ctx: Context, label: string, fallback: T, action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof CliError)) {
      throw error;
    }
    ctx.warnings.push(`${label}: ${error.message}`);
    return fallback;
  }
};

const removeWorktree = async (ctx: Context, force: boolean, config: Config): Promise<void> => {
  if (force) {
    const forcedRemoval = await gitRun(ctx.root, 'worktree', 'remove', '--force', '--force', ctx.target);
    if (forcedRemoval.status !== 0 || existsSync(ctx.target)) {
      rmSync(ctx.target, { force: true, recursive: true });
      await gitRun(ctx.root, 'worktree', 'prune');
    }
    return;
  }
  await guardWorkToLose(ctx.target, { removing: ctx.root }, ctx.root, rebuildableSegments(config, ctx.origin.github));
  const removal = await gitRun(ctx.root, '-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', ctx.target);
  if (removal.status === 0) {
    return;
  }
  if (!removal.stderr.includes('working trees containing submodules cannot be moved or removed')) {
    throw new CliError('git_failed', removal.stderr.trim());
  }
  await gitMust(ctx.root, 'worktree', 'remove', '--force', ctx.target);
};

const closeBlocks = async (ctx: Context, blocks: number[]): Promise<number[]> => {
  const closed = await Promise.all(
    blocks.map(
      async block =>
        await warnOnCliError(ctx, `block ${block} not closed`, null, async () => {
          await close(block);
          return block;
        }),
    ),
  );
  return closed.filter(block => block !== null);
};

const blocksIn = (listing: TernListing, dir: string): WorktreeBlock[] => [
  ...blocksUnder(listing, dir),
  ...parkedUnder(listing, dir).map(block => ({ block, session: null, tab: null })),
];

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'pwsh', 'powershell', 'cmd.exe']);

/** The first process other than this `tern-wt remove` that the shell `pid` of `block` started, for example a job in the background, or null. A failed `pgrep` is `tern_failed`. */
const jobOf = async (block: number, pid: number): Promise<TernProcess | null> => {
  const listed = await runProcess(['pgrep', '-l', '-P', String(pid)]);
  if (listed.status === 1) {
    return null;
  }
  if (listed.status !== 0) {
    throw new CliError('tern_failed', `Cannot inspect block ${block}: pgrep exited ${listed.status}: ${listed.stderr.trim()}`);
  }
  const jobs = listed.stdout
    .trim()
    .split('\n')
    .map(line => {
      const gap = line.indexOf(' ');
      const name = line.slice(gap + 1);
      return { argv: [name], cwd: null, name, pid: Number(line.slice(0, gap)) };
    });
  return jobs.find(job => job.pid !== process.pid) ?? null;
};

/**
 * The process that keeps `block` busy, or null. Idle: no program, or a shell at its prompt that runs no job.
 * A shell is at its prompt with no foreground process, when it holds its own terminal, or when this `tern-wt remove` holds it.
 * A program other than a shell is busy also with no foreground process.
 */
const busyProcess = async (block: number, { child, foreground }: TernProcessSnapshot): Promise<TernProcess | null> => {
  const atPrompt = child !== null && SHELLS.has(child.name) && [undefined, child.pid, process.pid].includes(foreground?.pid);
  return atPrompt ? await jobOf(block, child.pid) : (foreground ?? child);
};

const placeOf = (tab: TernTab | null): string => {
  if (tab === null) {
    return 'parked';
  }
  return `in tab ${tab.name === null ? tab.id : JSON.stringify(tab.name)}`;
};

/** Throws `busy_tabs` when a terminal block in `blocks` runs a program or a job other than its idle shell. It does not read a block that is not a terminal. */
const guardBusyTabs = async (blocks: WorktreeBlock[]): Promise<void> => {
  const terminals = blocks.filter(({ block }) => block.program !== '');
  const found = await Promise.all(
    terminals.map(async entry => {
      const busyWith = await busyProcess(entry.block.id, await processOf(entry.block.id));
      return busyWith === null ? [] : [{ ...entry, process: busyWith }];
    }),
  );
  const busy = found.flat();
  if (busy.length === 0) {
    return;
  }
  const described = busy.map(({ block, process, tab }) => `${block.id} ${placeOf(tab)} (${process.argv.join(' ') || process.name})`);
  const reported: BusyBlock[] = busy.map(({ block, process, session, tab }) => ({ block: block.id, process, session: session?.id ?? null, tab: tab?.id ?? null }));
  throw new CliError('busy_tabs', `Busy blocks: ${described.join(', ')}. Pass --close-busy-tabs to close them after the user agrees`, { blocks: reported });
};

const hasMergedPullRequest = async (ctx: Context, repoRef: GithubRepoRef | null, branch: string): Promise<boolean> => {
  if (repoRef === null) {
    return false;
  }
  const { error, prs } = await listPullRequests(repoRef, [`--head=${branch}`, '--state', 'merged'], ['headRefOid']);
  if (error !== null) {
    ctx.warnings.push(`merged PR check failed: ${error}`);
    return false;
  }
  const held = await Promise.all(prs.map(async pr => await isAncestor(ctx.root, `refs/heads/${branch}`, pr.headRefOid)));
  return held.includes(true);
};

const isMerged = async (ctx: Context, branch: string): Promise<boolean> => {
  const fetchWarning = await fetchOrigin(ctx.root, false);
  if (fetchWarning !== null) {
    ctx.warnings.push(fetchWarning);
  }
  const base = await defaultBranch(ctx.root, ctx.origin.github);
  return (await isAncestor(ctx.root, `refs/heads/${branch}`, `origin/${base}`)) || (await hasMergedPullRequest(ctx, ctx.origin.github, branch));
};

const applyPolicy = async (ctx: Context, teardown: Teardown, branch: string): Promise<BranchKept | null> => {
  if (teardown === 'worktree') {
    return 'policy';
  }
  if (teardown === 'worktree+merged-branch' && !(await warnOnCliError(ctx, 'merge check failed', false, async () => await isMerged(ctx, branch)))) {
    ctx.warnings.unshift(`kept local branch ${branch}: not merged`);
    return 'not_merged';
  }
  const deletion = await gitRun(ctx.root, 'branch', '-D', '--', branch);
  if (deletion.status !== 0) {
    ctx.warnings.unshift(`branch ${branch} not deleted: ${deletion.stderr.trim()}`);
    return 'not_deleted';
  }
  return null;
};

/**
 * `remove <path> [--force] [--close-busy-tabs] [--keep-tab]`: removes a tern-managed worktree, closes the Tern blocks in the worktree,
 * then deletes its branch if the teardown policy tells it to. Ignored files that are hard to rebuild stop it like uncommitted changes do.
 * A block that runs a program or a job other than its idle shell stops it with `busy_tabs`, also with `--force`. `--close-busy-tabs` skips that check.
 * The block of this `tern-wt remove` (`$TERN_PANE`) is idle when it is a shell that runs only this `tern-wt remove`. It stays open with a warning in each mode.
 */
export const run = async (args: string[]): Promise<RemoveResult> => {
  const options = parse(args);
  const { target } = options;
  const config = loadConfig();
  const wtRoot = await worktreeRoot();
  if (!isUnder(target, wtRoot.dir)) {
    throw new CliError('not_managed', `${target} is not under ${wtRoot.dir}`);
  }
  const checkout = await requireCheckoutAt(target);
  if (checkout.role !== 'linked') {
    throw new CliError('not_managed', `${target} is not the top directory of a linked worktree of ${checkout.main}`);
  }
  const { main } = checkout;
  const owner = worktreeOwner(wtRoot, main, target);
  if (owner !== 'tern') {
    const layout = path.join(wtRoot.dir, path.basename(main), '<slug>');
    throw new CliError('not_managed', owner === 'omp' ? `${target} is an omp-owned worktree, not ${layout}` : `${target} is not ${layout}`);
  }
  const branch = await currentBranch(target);
  const ctx: Context = { origin: await readOrigin(main), root: main, target, warnings: [] };
  const blocks = options['keep-tab'] ? [] : await warnOnCliError(ctx, 'tabs not closed', [], async () => blocksIn(await ls(), target));
  const ownPane = envVar('TERN_PANE');
  const own = blocks.filter(({ block }) => String(block.id) === ownPane).map(({ block }) => block.id);
  const others = blocks.filter(({ block }) => !own.includes(block.id));
  await guardBusyTabs(options['close-busy-tabs'] ? [] : blocks);
  await removeWorktree(ctx, options.force, config);
  ctx.warnings.push(...own.map(block => `block ${block} not closed: it runs this tern-wt remove`));
  const closedBlocks = await closeBlocks(
    ctx,
    others.map(({ block }) => block.id),
  );
  const branchKept = branch === null ? null : await applyPolicy(ctx, config.teardown, branch);
  return { branch, branchDeleted: branch !== null && branchKept === null, branchKept, closedBlocks, removed: target, repo: main, warnings: ctx.warnings };
};
