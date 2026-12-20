import path from "node:path";

import { detach, tool } from "@/core/proc/proc.ts";
import type { ErrorCode } from "@/core/proc/proc.ts";
import { findExecutable } from "@/omp/omp.ts";

const external = (envVar: string, name: string) => () =>
  findExecutable(envVar, name) ?? name;

const PROGRAMS = {
  gh: () => "gh",
  git: () => "git",
  omp: external("TERN_WT_OMP", "omp"),
  ovnfs: external("TERN_WT_OVNFS", "ovnfs"),
  "tern-wt": () => path.join(import.meta.dirname, "..", "..", "bin", "tern-wt"),
};

/** One process of a plan: the tool, its arguments, its folder and the error code of its failure. */
export interface Step {
  tool: keyof typeof PROGRAMS;
  args: string[];
  cwd?: string;
  code: ErrorCode;
}

/** What a mutating command does: `steps` in order, `fallback` when a step fails, then `background` without a wait. */
export interface Plan<R> {
  steps: Step[];
  fallback: Step[] | null;
  background: Step[];
  result: R;
}

const runSteps = async (steps: Step[]) => {
  if (steps.length === 0) {
    return;
  }

  const [step, ...rest] = steps;
  await tool(PROGRAMS[step.tool](), step.code).must(step.args, {
    cwd: step.cwd,
  });
  await runSteps(rest);
};

const QUOTE_IN_QUOTES = String.raw`'\''`;

const quote = (word: string) => `'${word.replaceAll("'", QUOTE_IN_QUOTES)}'`;

const shellLine = (step: Step) => {
  const line = [PROGRAMS[step.tool](), ...step.args].map(quote).join(" ");

  return step.cwd === undefined ? line : `cd ${quote(step.cwd)} && ${line}`;
};

/** Runs `plan`: its steps, else its fallback from the start, then starts its background steps in one detached shell. */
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
