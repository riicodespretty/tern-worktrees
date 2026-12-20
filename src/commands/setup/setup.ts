import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { realpathOfExistingPart, userHome } from "@/config/paths/paths.ts";
import { CliError } from "@/core/proc/proc.ts";

/** What `setup` did to a symbolic link. */
export type LinkAction = "created" | "kept" | "replaced";

/** A symbolic link that `setup` manages, its target and what `setup` did to it. */
export interface SetupLink {
  path: string;
  target: string;
  action: LinkAction;
}

/** The skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`: `setup` keeps it, or removes it with `--remove-old-skill-link`. */
export interface OldSkillLink {
  path: string;
  target: string;
  action: "kept" | "removed";
}

/** The output of `setup`. It has no `oldSkillLink` when no skill link of earlier versions is there. */
export interface SetupResult {
  links: SetupLink[];
  oldSkillLink?: OldSkillLink;
}

const SKILL = "tern-worktrees";

const conflict = (target: string, reason: string) =>
  new CliError("path_conflict", `${target} ${reason}`, { path: target });

const onDisk = <T>(target: string, action: () => T) => {
  try {
    return action();
  } catch (error) {
    throw conflict(target, `cannot be used: ${String(error)}`);
  }
};

const existingAncestor = (dir: string) => {
  try {
    lstatSync(dir);

    return dir;
  } catch {
    return existingAncestor(path.dirname(dir));
  }
};

const linkAction = (link: string, target: string) => {
  const stat = onDisk(link, () => lstatSync(link, { throwIfNoEntry: false }));

  if (!stat) {
    return "created";
  }

  if (!stat.isSymbolicLink()) {
    throw conflict(link, "exists and is not a symbolic link");
  }

  return onDisk(link, () => readlinkSync(link)) === target
    ? "kept"
    : "replaced";
};

const checkLink = (link: string, target: string) => {
  const ancestor = existingAncestor(path.dirname(link));

  if (!onDisk(ancestor, () => statSync(ancestor)).isDirectory()) {
    throw conflict(ancestor, "is not a directory");
  }

  if (linkAction(link, target) !== "kept") {
    onDisk(ancestor, () => {
      accessSync(ancestor, constants.W_OK);
    });
  }

  return { path: link, target };
};

const writeLink = (planned: Omit<SetupLink, "action">) => {
  const { path: link, target } = planned;
  const action = linkAction(link, target);

  return onDisk(link, () => {
    if (action === "replaced") {
      unlinkSync(link);
    }

    if (action !== "kept") {
      mkdirSync(path.dirname(link), { recursive: true });

      try {
        symlinkSync(target, link);
      } catch (error) {
        // SAFETY: `symlinkSync` throws a Node error, which has an optional string `code`.
        if (
          (error as NodeJS.ErrnoException).code !== "EEXIST" ||
          !lstatSync(link).isSymbolicLink() ||
          readlinkSync(link) !== target
        ) {
          throw error;
        }

        return { ...planned, action: "kept" } satisfies SetupLink;
      }
    }

    return { ...planned, action } satisfies SetupLink;
  });
};

const oldSkillTarget = (link: string) => {
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() !== true) {
    return null;
  }

  const target = readlinkSync(link);

  return path.basename(target) === SKILL &&
    (!existsSync(link) || existsSync(path.join(link, "SKILL.md")))
    ? target
    : null;
};

/**
 * `setup`: links `~/.local/bin/tern-wt` and `~/.agents/skills/tern-worktrees` to this package after it checks the two, and reports or removes
 * the skill link of earlier versions.
 */
export const run = (args: string[]) => {
  const { values } = parseArgs({
    args,
    options: { "remove-old-skill-link": { type: "boolean" } },
  });

  const pkg = realpathSync(path.join(import.meta.dirname, "..", "..", ".."));
  const home = userHome();
  const skillLink = path.join(home, ".agents", "skills", SKILL);

  const checked = [
    checkLink(
      path.join(home, ".local", "bin", "tern-wt"),
      path.join(pkg, "bin", "tern-wt")
    ),
    checkLink(skillLink, path.join(pkg, "skills", SKILL)),
  ];

  const oldLink = path.join(home, ".omp", "agent", "skills", SKILL);

  const sharedFolder =
    realpathOfExistingPart(path.dirname(oldLink)) ===
    realpathOfExistingPart(path.dirname(skillLink));

  const oldTarget = sharedFolder ? null : oldSkillTarget(oldLink);
  const result: SetupResult = { links: checked.map(writeLink) };

  if (oldTarget === null) {
    return result;
  }

  const remove = values["remove-old-skill-link"] === true;

  if (remove) {
    onDisk(oldLink, () => {
      unlinkSync(oldLink);
    });
  }

  const withOldLink: SetupResult = {
    ...result,
    oldSkillLink: {
      action: remove ? "removed" : "kept",
      path: oldLink,
      target: oldTarget,
    },
  };

  return withOldLink;
};
