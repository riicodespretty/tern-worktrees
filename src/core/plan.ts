import path from "node:path";

import { inOrder } from "@/core/in-order.ts";
import { detach, tool } from "@/core/proc/proc.ts";
import type { ErrorCode } from "@/core/proc/proc.ts";
import { findExecutable } from "@/omp/omp.ts";

const external = (envVar: string, name: string) => () =>
  findExecutable(envVar, name) ?? name;

const PROGRAMS = {
  gh: () => "gh",
  git: () => "git",
  ovnfs: external("TERN_WT_OVNFS", "ovnfs"),
  "tern-wt": () => path.join(import.meta.dirname, "..", "..", "bin", "tern-wt"),
};

/**
 * One process of a plan: the tool, its arguments, its folder and the error code of its failure. When it fails with `retry.when` in its
 * error output, it runs one more time with `retry.args`. `undo` reverses it when a subsequent step of its list fails. An undo runs one time.
 */
export interface Step {
  tool: keyof typeof PROGRAMS;
  args: string[];
  cwd?: string;
  code: ErrorCode;
  retry?: { when: string; args: string[] };
  undo?: Step;
}

/** A process that a plan starts and does not wait for, so it has no error code. */
export type BackgroundStep = Pick<Step, "tool" | "args" | "cwd">;

/** What a mutating command does: `steps` in order, else `fallback` when a step fails, then `background`, which the command does not wait for. */
export interface Plan<R> {
  steps: Step[];
  fallback: Step[] | null;
  background: BackgroundStep[];
  result: R;
}

const runStep = async (step: Step) => {
  const program = tool(PROGRAMS[step.tool](), step.code);
  const opts = { cwd: step.cwd };

  try {
    await program.must(step.args, opts);
  } catch (error) {
    const { retry } = step;

    if (!retry || !String(error).includes(retry.when)) {
      throw error;
    }

    await program.must(retry.args, opts);
  }
};

const undoStep = async ({ undo }: Step) => {
  if (undo) {
    await tool(PROGRAMS[undo.tool](), undo.code).run(undo.args, {
      cwd: undo.cwd,
    });
  }
};

const runSteps = async (steps: Step[]) => {
  let ran = 0;

  try {
    await inOrder(steps, async (step) => {
      await runStep(step);
      ran += 1;
    });
  } catch (error) {
    await inOrder(steps.slice(0, ran).toReversed(), undoStep);
    throw error;
  }
};

const QUOTE_IN_QUOTES = String.raw`'\''`;

const quote = (word: string) => `'${word.replaceAll("'", QUOTE_IN_QUOTES)}'`;

const shellLine = (step: BackgroundStep) => {
  const line = [PROGRAMS[step.tool](), ...step.args].map(quote).join(" ");

  return step.cwd === undefined ? line : `cd ${quote(step.cwd)} && ${line}`;
};

/**
 * Runs the steps of `plan`, or its whole fallback if a step fails, then starts its background steps in one detached shell. When a step fails,
 * the `undo` of every step before it in its list runs, last step first. Errors of an undo are ignored.
 */
export const runPlan = async <R>(plan: Plan<R>) => {
  let used: "steps" | "fallback" = "steps";

  try {
    await runSteps(plan.steps);
  } catch (error) {
    if (plan.fallback === null) {
      throw error;
    }

    used = "fallback";
    await runSteps(plan.fallback);
  }

  if (plan.background.length > 0) {
    detach([
      "sh",
      "-c",
      plan.background.map((step) => `(${shellLine(step)})`).join("; "),
    ]);
  }

  return { result: plan.result, used };
};
