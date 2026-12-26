import path from "node:path";

import type {
  CreateStatus,
  CreatedTab,
  Placed,
} from "@/commands/create/plan.ts";
import { setupCommands } from "@/config/config.ts";
import type { Config } from "@/config/config.ts";
import { CliError } from "@/core/proc/proc.ts";
import type { Origin } from "@/github/github.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";
import {
  blocksUnder,
  focus,
  ls,
  newSession,
  newTab,
  rename,
  sessionForRepo,
  typeInto,
  waitForPrompt,
} from "@/tern/tern.ts";

const SETUP_PROMPT_SECONDS = 30;

/** What the tab and setup steps of `create` read, and the warnings of the run that they add to. */
interface Context {
  checkouts: OvnfsCheckout[];
  config: Config;
  origin: Origin;
  root: string;
  warnings: string[];
}

const openTab = async (ctx: Context, placed: Placed) => {
  const listing = await ls();
  const existingBlock = blocksUnder(listing, placed.path).at(0);

  if (existingBlock) {
    await focus(existingBlock.block.id);

    return {
      block: existingBlock.block.id,
      opened: false,
      session: existingBlock.session.name,
    };
  }

  const session = await sessionForRepo(listing, ctx.root, ctx.checkouts);

  const repoName = path.basename(ctx.root);

  const block =
    session === null
      ? await newSession(repoName, placed.path)
      : await newTab(session.name, placed.path);

  await rename(block, placed.branch);

  return { block, opened: true, session: session?.name ?? repoName };
};

/**
 * Focuses the Tern block of the worktree, or opens a tab for it. If Tern fails, it adds the warning `tab not opened:` and
 * returns null.
 *
 * @param ctx - The context of the `create` run that collects the warnings.
 * @param placed - The worktree of the branch.
 * @returns The tab of the worktree, or null when Tern failed.
 */
export const tryOpenTab = async (ctx: Context, placed: Placed) => {
  try {
    return await openTab(ctx, placed);
  } catch (error) {
    if (error instanceof CliError) {
      ctx.warnings.push(`tab not opened: ${error.message}`);

      return null;
    }

    throw error;
  }
};

/**
 * The setup commands of the repository as one line, with ` && ` between them. Null unless the worktree is new and the options file lists commands for the name with owner of its GitHub origin.
 *
 * @param ctx - The context of the `create` run.
 * @param status - How `create` got the worktree.
 * @returns The setup line, or null when there are no setup commands to run.
 */
export const setupLine = (ctx: Context, status: CreateStatus) => {
  const repoRef = status === "created" ? ctx.origin.github : null;
  const commands = repoRef === null ? [] : setupCommands(ctx.config, repoRef);

  return commands.length === 0 ? null : commands.join(" && ");
};

/**
 * Waits for the shell prompt in the tab that `create` opened, and then types `line` there. Without a tab, it adds no warning,
 * because the caller types the line. If the tab was already open, no prompt appears within {@link SETUP_PROMPT_SECONDS}, or
 * Tern fails, it adds a warning and keeps the worktree.
 *
 * @param ctx - The context of the `create` run that collects the warnings.
 * @param line - The setup commands as one line.
 * @param tab - The Tern tab of the worktree, or null when there is no tab.
 * @returns True when `create` typed the line into the tab, else false.
 */
export const typeSetup = async (
  ctx: Context,
  line: string,
  tab: CreatedTab | null
) => {
  if (tab === null) {
    return false;
  }

  if (!tab.opened) {
    ctx.warnings.push("setup not run: the tab was open before");

    return false;
  }

  try {
    if (!(await waitForPrompt(tab.block, SETUP_PROMPT_SECONDS))) {
      ctx.warnings.push(
        `setup not run: no shell prompt in ${SETUP_PROMPT_SECONDS} s`
      );

      return false;
    }

    await typeInto(tab.block, line);

    return true;
  } catch (error) {
    // SAFETY: `waitForPrompt` and `typeInto` throw a CliError only.
    ctx.warnings.push(`setup not run: ${(error as CliError).message}`);

    return false;
  }
};
