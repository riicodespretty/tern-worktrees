import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseYAML } from "confbox/yaml";
import { afterEach, describe, expect, it } from "vite-plus/test";

type Value = boolean | string;

type Parse = () => Value;

interface WorkflowStep {
  env?: Record<string, string>;
  name?: string;
  run?: string;
}

interface WorkflowJob {
  if?: string;
  name?: string;
  needs?: string | string[];
  steps?: WorkflowStep[];
}

interface WorkflowDocument {
  jobs?: Record<string, WorkflowJob>;
}

interface Run {
  event: string;
  needsFailed: boolean;
  ref: string;
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");

const TOKEN = /&&|\|\||==|!=|!|\(|\)|,|'[^']*'|[\w.-]+/gu;

const EXPRESSION = /^\$\{\{(?<body>.*)\}\}$/su;

const STATUS_FUNCTION = /\b(?:always|cancelled|failure|success)\(/u;

const GIT_ENV = {
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  PATH: process.env.PATH,
};

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
  env: GIT_ENV,
}).trim();

const folders: string[] = [];

const job = (name: string) => {
  const found = parseYAML<WorkflowDocument>(
    readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf-8")
  ).jobs?.[name];

  if (!found) {
    throw new Error(`ci.yml has no job ${name}`);
  }

  return found;
};

const truthy = (value: Value) => value !== false && value !== "";

const callFunction = (name: string, args: Value[], run: Run) => {
  if (name === "always") {
    return true;
  }

  if (name === "success") {
    return !run.needsFailed;
  }

  if (name === "failure") {
    return run.needsFailed;
  }

  if (name === "cancelled") {
    return false;
  }

  if (name === "startsWith") {
    return String(args[0])
      .toLowerCase()
      .startsWith(String(args[1]).toLowerCase());
  }

  throw new Error(`unknown function ${name}`);
};

const contextValue = (name: string, run: Run) => {
  if (name === "github.event_name") {
    return run.event;
  }

  if (name === "github.ref") {
    return run.ref;
  }

  throw new Error(`unknown context ${name}`);
};

const evaluate = (expression: string, run: Run) => {
  const tokens =
    (EXPRESSION.exec(expression.trim())?.groups?.body ?? expression).match(
      TOKEN
    ) ?? [];

  let index = 0;

  const accept = (token: string) => {
    if (tokens[index] !== token) {
      return false;
    }

    index += 1;

    return true;
  };

  const take = () => {
    const token = tokens[index] ?? "";
    index += 1;

    return token;
  };

  const parseOr: Parse = () => {
    let value = parseAnd();

    while (accept("||")) {
      const right = parseAnd();
      value = truthy(value) ? value : right;
    }

    return value;
  };

  const parseCall = (name: string) => {
    const args: Value[] = [];

    while (!accept(")")) {
      args.push(parseOr());
      accept(",");
    }

    return callFunction(name, args, run);
  };

  const parsePrimary: Parse = () => {
    const token = take();

    if (token === "(") {
      const value = parseOr();
      accept(")");

      return value;
    }

    if (token.startsWith("'")) {
      return token.slice(1, -1);
    }

    if (accept("(")) {
      return parseCall(token);
    }

    return contextValue(token, run);
  };

  const parseUnary: Parse = () =>
    accept("!") ? !truthy(parseUnary()) : parsePrimary();

  const parseComparison: Parse = () => {
    const left = parseUnary();

    if (accept("==")) {
      return left === parseUnary();
    }

    if (accept("!=")) {
      return left !== parseUnary();
    }

    return left;
  };

  const parseAnd: Parse = () => {
    let value = parseComparison();

    while (accept("&&")) {
      const right = parseComparison();
      value = truthy(value) ? right : value;
    }

    return value;
  };

  const value = parseOr();

  if (index !== tokens.length) {
    throw new Error(`cannot read ${expression}`);
  }

  return value;
};

const jobRuns = (
  name: string,
  event: string,
  ref: string,
  needsFailed = false
) => {
  const condition = job(name).if;

  if (condition === undefined) {
    return !needsFailed;
  }

  const implicitSuccess = !STATUS_FUNCTION.test(condition);

  return (
    (!implicitSuccess || !needsFailed) &&
    truthy(evaluate(condition, { event, needsFailed, ref }))
  );
};

const RUNS = [
  ["pull_request", "refs/pull/7/merge", true, false],
  ["push", "refs/heads/develop", false, true],
  ["push", "refs/heads/release/1.2.0", false, false],
  ["push", "refs/heads/hotfix/1.2.1", true, false],
  ["push", "refs/heads/wiki-sync", false, false],
  ["workflow_dispatch", "refs/heads/develop", false, true],
  ["workflow_dispatch", "refs/heads/release/1.2.0", false, false],
  ["workflow_dispatch", "refs/heads/hotfix/1.2.1", true, false],
  ["workflow_dispatch", "refs/heads/wiki-sync", false, false],
  ["workflow_dispatch", "refs/heads/feat/12-dark-mode", false, true],
  ["workflow_dispatch", "refs/heads/main", false, true],
] as const;

const gateStep = () => {
  const step = job("release-gate").steps?.find(
    (candidate) => candidate.name === "Gate of the branch"
  );

  if (step?.run === undefined) {
    throw new Error("release-gate has no step Gate of the branch");
  }

  return { env: step.env ?? {}, run: step.run };
};

const runGate = (
  branch: string,
  event: string,
  ciResult: string,
  mutationResult: string,
  cwd?: string
) => {
  const result = spawnSync(
    "/bin/bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", gateStep().run],
    {
      cwd,
      encoding: "utf-8",
      env: {
        ...GIT_ENV,
        BRANCH: branch,
        CI_RESULT: ciResult,
        EVENT: event,
        MUTATION_RESULT: mutationResult,
      },
    }
  );

  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync(GIT, args, { cwd, encoding: "utf-8", env: GIT_ENV });

const commit = (cwd: string, files: readonly string[], label: string) => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), `${file} of the ${label} commit\n`);
  }

  git(cwd, "add", "--all");
  git(cwd, "commit", "--quiet", "--allow-empty", "--message", label);
};

const branchCheckout = (trunk: string, files: readonly string[]) => {
  const cwd = mkdtempSync(path.join(realpathSync(tmpdir()), "release-gate-"));
  folders.push(cwd);
  git(cwd, "init", "--quiet", "--initial-branch=main");
  commit(cwd, ["README.md", "src/a.ts"], "base");
  git(cwd, "update-ref", `refs/remotes/origin/${trunk}`, "HEAD");
  commit(cwd, files, "head");
  cpSync(path.join(ROOT, "scripts"), path.join(cwd, "scripts"), {
    recursive: true,
  });

  return cwd;
};

describe("the name of the gate job", () => {
  it.each([
    ["pull_request", "refs/pull/7/merge", "Pull request gate"],
    ["push", "refs/heads/develop", "Release gate"],
    ["push", "refs/heads/release/1.2.0", "Release gate"],
    ["workflow_dispatch", "refs/heads/feat/12-dark-mode", "Release gate"],
    ["workflow_dispatch", "refs/heads/release/1.2.0", "Release gate"],
  ] as const)("is the check name of %s on %s: %s", (event, ref, name) => {
    expect(
      evaluate(job("release-gate").name ?? "", {
        needsFailed: false,
        event,
        ref,
      })
    ).toBe(name);
  });
});

describe("jobs of the CI workflow for each event", () => {
  it.each(RUNS)(
    "%s on %s runs ci: %s, the mutation jobs: %s",
    (event, ref, ci, mutation) => {
      expect({
        ci: jobRuns("ci", event, ref),
        mutation: jobRuns("mutation", event, ref),
        mutationGate: jobRuns("mutation-gate", event, ref),
      }).toStrictEqual({ ci, mutation, mutationGate: mutation });
    }
  );

  it.each(RUNS)(
    "%s on %s runs Release gate, also when a job that it needs failed",
    (event, ref) => {
      expect([
        jobRuns("release-gate", event, ref),
        jobRuns("release-gate", event, ref, true),
      ]).toStrictEqual([true, true]);
    }
  );

  it("makes Release gate wait for ci and Mutation testing and read their results", () => {
    expect(job("release-gate").needs).toStrictEqual(["ci", "mutation-gate"]);
    expect(gateStep().env).toMatchObject({
      BRANCH: `\${{ github.head_ref || github.ref_name }}`,
      CI_RESULT: `\${{ needs.ci.result }}`,
      MUTATION_RESULT: `\${{ needs.mutation-gate.result }}`,
    });
  });
});

describe("the decision of Release gate", () => {
  afterEach(() => {
    for (const folder of folders.splice(0)) {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it.each([
    ["hotfix/1.2.1", "push", "success", "skipped", 0],
    ["hotfix/1.2.1", "push", "failure", "skipped", 1],
    ["hotfix/1.2.1", "workflow_dispatch", "cancelled", "skipped", 1],
    ["hotfix/1.2.1", "pull_request", "failure", "skipped", 1],
    ["develop", "push", "skipped", "success", 0],
    ["develop", "push", "skipped", "failure", 1],
    ["develop", "workflow_dispatch", "skipped", "cancelled", 1],
    ["main", "workflow_dispatch", "skipped", "skipped", 1],
    ["feat/12-dark-mode", "pull_request", "success", "skipped", 0],
    ["feat/12-dark-mode", "pull_request", "failure", "skipped", 1],
  ] as const)(
    "%s on %s with ci %s and Mutation testing %s exits %i",
    (branch, event, ciResult, mutationResult, status) => {
      expect(runGate(branch, event, ciResult, mutationResult).status).toBe(
        status
      );
    }
  );

  it.each([
    [
      "wiki-sync",
      "push",
      "main",
      ["docs/Usage.md"],
      { status: 0, stderr: "", stdout: "wiki-sync: only docs/ changed\n" },
    ],
    [
      "wiki-sync",
      "pull_request",
      "main",
      ["docs/Usage.md", "README.md"],
      {
        status: 1,
        stderr: "",
        stdout: "wiki-sync: 1 paths are not permitted\nREADME.md\n",
      },
    ],
    [
      "release/1.2.0",
      "push",
      "develop",
      ["CHANGELOG.md", "src/a.ts"],
      {
        status: 1,
        stderr: "",
        stdout: "release: 1 paths are not permitted\nsrc/a.ts\n",
      },
    ],
    [
      "release/1.2.0",
      "pull_request",
      "develop",
      ["CHANGELOG.md", "plugin.toml", "docs/adr/x.md"],
      {
        status: 2,
        stderr: "usage: sh scripts/release-gate.sh <commit> <owner/name>\n",
        stdout: "",
      },
    ],
  ] as const)(
    "%s on %s from %s with the changed paths %j checks the paths first",
    (branch, event, trunk, files, result) => {
      expect(
        runGate(
          branch,
          event,
          "skipped",
          "skipped",
          branchCheckout(trunk, files)
        )
      ).toStrictEqual(result);
    }
  );
});
