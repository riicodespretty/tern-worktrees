import path from "node:path";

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
 * error output, it runs one more time with `retry.args`.
 */
export interface Step {
  tool: keyof typeof PROGRAMS;
  args: string[];
  cwd?: string;
  code: ErrorCode;
  retry?: { when: string; args: string[] };
}

/** What a mutating command does: `steps` in order, `undo` and then `fallback` when a step fails, and last `background` without a wait. */
export interface Plan<R> {
  steps: Step[];
  undo: Step[];
  fallback: Step[] | null;
  background: Step[];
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

const runSteps = async (steps: Step[], ignoreErrors = false) => {
  if (steps.length === 0) {
    return;
  }

  const [step, ...rest] = steps;

  try {
    await runStep(step);
  } catch (error) {
    if (!ignoreErrors) {
      throw error;
    }
  }

  await runSteps(rest, ignoreErrors);
};

const QUOTE_IN_QUOTES = String.raw`'\''`;

const quote = (word: string) => `'${word.replaceAll("'", QUOTE_IN_QUOTES)}'`;

const shellLine = (step: Step) => {
  const line = [PROGRAMS[step.tool](), ...step.args].map(quote).join(" ");

  return step.cwd === undefined ? line : `cd ${quote(step.cwd)} && ${line}`;
};

/** Runs `plan`: its steps, else its undo steps and its fallback from the start, then starts its background steps in one detached shell. */
export const runPlan = async <R>(plan: Plan<R>) => {
  let used: "steps" | "fallback" = "steps";

  try {
    await runSteps(plan.steps);
  } catch (error) {
    await runSteps(plan.undo, true);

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
