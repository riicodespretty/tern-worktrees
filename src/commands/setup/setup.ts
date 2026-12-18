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

import { realpathOfExistingPart, userHome } from "@/config/paths.ts";
import { CliError } from "@/core/proc.ts";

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

/** The file system calls of `setup` that a second `setup` can race. A test passes a host that changes a link before a call. */
export interface LinkHost {
  /** Throws when this process cannot access `target` with `mode`. */
  access: (target: string, mode: number) => void;
  /** Makes the symbolic link `link` to `target`. */
  symlink: (target: string, link: string) => void;
}

/** The real file system calls of `setup`. */
export const linkHost: LinkHost = {
  access: accessSync,
  symlink: symlinkSync,
};

const conflict = (target: string, reason: string): CliError =>
  new CliError("path_conflict", `${target} ${reason}`, { path: target });

const onDisk = <T>(target: string, action: () => T): T => {
  try {
    return action();
  } catch (error) {
    throw conflict(target, `cannot be used: ${String(error)}`);
  }
};

const existingAncestor = (dir: string): string => {
  try {
    lstatSync(dir);

    return dir;
  } catch {
    return existingAncestor(path.dirname(dir));
  }
};

const existingDirAbove = (link: string): string => {
  const ancestor = existingAncestor(path.dirname(link));

  if (!onDisk(ancestor, () => statSync(ancestor)).isDirectory()) {
    throw conflict(ancestor, "is not a directory");
  }

  return ancestor;
};

const linkAction = (link: string, target: string): LinkAction => {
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

type PlannedLink = Pick<SetupLink, "path" | "target">;

const planLink = (
  link: string,
  target: string,
  host: LinkHost
): PlannedLink => {
  const ancestor = existingDirAbove(link);

  if (linkAction(link, target) !== "kept") {
    onDisk(ancestor, () => {
      host.access(ancestor, constants.W_OK);
    });
  }

  return { path: link, target };
};

/**
 * Makes `link`. When a second `setup`, from a window that starts at the same time, made the same link first, the link is `kept`.
 *
 * @param link - The link to make, with its path, its target and its planned action.
 * @param host - The file system calls of `setup`.
 * @returns The link with the action that `setup` did to it.
 */
const makeLink = (link: SetupLink, host: LinkHost): SetupLink => {
  try {
    host.symlink(link.target, link.path);

    return link;
  } catch (error) {
    // SAFETY: `symlinkSync` throws a Node error, which has an optional string `code`.
    if (
      (error as NodeJS.ErrnoException).code === "EEXIST" &&
      lstatSync(link.path).isSymbolicLink() &&
      readlinkSync(link.path) === link.target
    ) {
      return { ...link, action: "kept" };
    }

    throw error;
  }
};

/**
 * Checks the link again, then makes or replaces it.
 *
 * @param planned - The path and the target of the link that `setup` planned.
 * @param host - The file system calls of `setup`.
 * @returns The link with the action that `setup` did to it.
 */
const applyLink = (planned: PlannedLink, host: LinkHost): SetupLink => {
  const link: SetupLink = {
    ...planned,
    action: linkAction(planned.path, planned.target),
  };

  if (link.action === "kept") {
    return link;
  }

  return onDisk(link.path, () => {
    if (link.action === "replaced") {
      unlinkSync(link.path);
    }

    mkdirSync(path.dirname(link.path), { recursive: true });

    return makeLink(link, host);
  });
};

const SKILL = "tern-worktrees";

/**
 * The target of `link` when it is a symbolic link to a `tern-worktrees` skill folder, one with a `SKILL.md` or one that is gone, else null.
 *
 * @param link - The path of the skill link of earlier versions.
 * @returns The target of the link, or null when `link` is not a link to a `tern-worktrees` skill folder.
 */
const oldSkillTarget = (link: string): string | null => {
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
 * `setup`: links `~/.local/bin/tern-wt` to the CLI and `~/.agents/skills/tern-worktrees` to the skill of the package that it runs from.
 * It reports the skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`, and `--remove-old-skill-link` removes that link, not its target.
 * It checks each link and its parent directories before it changes anything, so a `path_conflict` keeps the machine as it was. A second run changes nothing.
 * When the two skills folders are one folder, that path is the new skill link, and `setup` reports no skill link of earlier versions.
 *
 * @param args - The arguments of `setup`, which can hold `--remove-old-skill-link`.
 * @param _input - The reader of standard input, which `setup` does not read.
 * @param host - The file system calls of `setup`, by default the real ones ({@link linkHost}).
 * @returns The links that `setup` manages and the skill link of earlier versions, if one is there.
 */
export const run = (
  args: string[],
  _input?: () => string,
  host: LinkHost = linkHost
): SetupResult => {
  const { values } = parseArgs({
    args,
    options: { "remove-old-skill-link": { type: "boolean" } },
  });

  const pkg = realpathSync(path.join(import.meta.dirname, "..", "..", ".."));
  const home = userHome();
  const skillLink = path.join(home, ".agents", "skills", SKILL);

  const links = [
    planLink(
      path.join(home, ".local", "bin", "tern-wt"),
      path.join(pkg, "bin", "tern-wt"),
      host
    ),
    planLink(skillLink, path.join(pkg, "skills", SKILL), host),
  ];

  const oldLink = path.join(home, ".omp", "agent", "skills", SKILL);

  const sharedFolder =
    realpathOfExistingPart(path.dirname(oldLink)) ===
    realpathOfExistingPart(path.dirname(skillLink));

  const oldTarget = sharedFolder ? null : oldSkillTarget(oldLink);

  const result: SetupResult = {
    links: links.map((link) => applyLink(link, host)),
  };

  if (oldTarget === null) {
    return result;
  }

  const remove = values["remove-old-skill-link"] === true;

  if (remove) {
    onDisk(oldLink, () => {
      unlinkSync(oldLink);
    });
  }

  return {
    ...result,
    oldSkillLink: {
      action: remove ? "removed" : "kept",
      path: oldLink,
      target: oldTarget,
    },
  };
};
