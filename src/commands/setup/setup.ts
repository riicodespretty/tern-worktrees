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

const SKILL = "tern-worktrees";

/** The file-system calls that {@link setupLinks} runs for access checks and links. */
export interface SetupFs {
  accessSync: typeof accessSync;
  symlinkSync: typeof symlinkSync;
}

const REAL_SETUP_FS: SetupFs = { accessSync, symlinkSync };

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

const checkLink = (link: string, target: string, fs: SetupFs) => {
  const ancestor = existingAncestor(path.dirname(link));

  if (!onDisk(ancestor, () => statSync(ancestor)).isDirectory()) {
    throw conflict(ancestor, "is not a directory");
  }

  if (linkAction(link, target) !== "kept") {
    onDisk(ancestor, () => {
      fs.accessSync(ancestor, constants.W_OK);
    });
  }

  return { path: link, target };
};

const writeLink = (planned: { path: string; target: string }, fs: SetupFs) => {
  const { path: link, target } = planned;
  const action = linkAction(link, target);

  return onDisk(link, () => {
    if (action === "replaced") {
      unlinkSync(link);
    }

    if (action !== "kept") {
      mkdirSync(path.dirname(link), { recursive: true });

      try {
        fs.symlinkSync(target, link);
      } catch (error) {
        // SAFETY: `symlinkSync` throws a Node error, which has an optional string `code`.
        if (
          (error as NodeJS.ErrnoException).code !== "EEXIST" ||
          !lstatSync(link).isSymbolicLink() ||
          readlinkSync(link) !== target
        ) {
          throw error;
        }

        return { ...planned, action: "kept" };
      }
    }

    return { ...planned, action };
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
 * Runs `setup` with the given file-system hooks `fs`.
 */
export const setupLinks = (args: string[], fs: SetupFs = REAL_SETUP_FS) => {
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
      path.join(pkg, "bin", "tern-wt"),
      fs
    ),
    checkLink(skillLink, path.join(pkg, "skills", SKILL), fs),
  ];

  const oldLink = path.join(home, ".omp", "agent", "skills", SKILL);

  const sharedFolder =
    realpathOfExistingPart(path.dirname(oldLink)) ===
    realpathOfExistingPart(path.dirname(skillLink));

  const oldTarget = sharedFolder ? null : oldSkillTarget(oldLink);
  const links = checked.map((planned) => writeLink(planned, fs));

  if (oldTarget === null) {
    return { links };
  }

  const remove = values["remove-old-skill-link"] === true;

  if (remove) {
    onDisk(oldLink, () => {
      unlinkSync(oldLink);
    });
  }

  return {
    links,
    oldSkillLink: {
      action: remove ? "removed" : "kept",
      path: oldLink,
      target: oldTarget,
    },
  };
};

/**
 * `setup`: links `~/.local/bin/tern-wt` and `~/.agents/skills/tern-worktrees` to this package after it checks the two, and reports or removes
 * the skill link of earlier versions.
 */
export const run = (args: string[]) => setupLinks(args);
