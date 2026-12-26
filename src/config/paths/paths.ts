import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { ompSettings } from "@/omp/omp.ts";

const PLUGIN_ID = "tern-worktrees";

/** The value of the env var `name`, with an empty value read as unset. */
export const envVar = (name: string) => {
  const value = process.env[name];

  return value === "" ? undefined : value;
};

/** The home directory of the user: `$HOME`, else the one the OS reports. */
export const userHome = () => envVar("HOME") ?? homedir();

/** The folder of tern-wt: `$TERN_WT_HOME`, else `~/.tern-wt`. */
export const ternWtHome = () =>
  envVar("TERN_WT_HOME") ?? path.join(userHome(), ".tern-wt");

const ternStateDir = () => {
  const configured = envVar("TERN_CONFIG_DIR");

  if (configured !== undefined) {
    return configured;
  }

  if (process.platform === "darwin") {
    return path.join(userHome(), "Library", "Application Support", "Tern");
  }

  return path.join(
    envVar("XDG_STATE_HOME") ?? path.join(userHome(), ".local", "state"),
    "tern"
  );
};

/** The plugin data directory that holds the options file: `$TERN_PLUGIN_DATA`, else in the Tern state directory. */
export const pluginData = () =>
  envVar("TERN_PLUGIN_DATA") ??
  path.join(ternStateDir(), "plugin-data", PLUGIN_ID);

/** Expands a leading `~` to the home directory. */
export const expandHome = (target: string) => {
  if (target === "~") {
    return userHome();
  }

  return target.startsWith("~/")
    ? path.join(userHome(), target.slice(2))
    : target;
};

/** The real path of `target`, even when it is not on disk: the real path of its nearest parent on disk plus the missing segments. */
export const realpathOfExistingPart = (target: string) => {
  try {
    return realpathSync.native(target);
  } catch {
    const real: string = path.join(
      realpathOfExistingPart(path.dirname(target)),
      path.basename(target)
    );

    return real;
  }
};

/** Tells if `child` is `parent` or inside it. It resolves symbolic links first and compares full path segments. */
export const isUnder = (child: string, parent: string) => {
  const realChild = realpathOfExistingPart(path.resolve(child));
  const realParent = realpathOfExistingPart(path.resolve(parent));

  const prefix = realParent.endsWith(path.sep)
    ? realParent
    : realParent + path.sep;

  return realChild === realParent || realChild.startsWith(prefix);
};

/** Creates the tern-wt folder with mode 700 if it is missing and `dir`, a folder that git, omp or gh creates next, is in it. */
export const makeTernWtHome = (dir: string) => {
  const home = ternWtHome();

  if (isUnder(dir, home)) {
    mkdirSync(home, { mode: 0o700, recursive: true });
  }
};

/** The worktree root, the directory that contains the linked worktrees of tern-wt. `omp` is true when it is the omp worktree root. */
export interface WorktreeRoot {
  dir: string;
  omp: boolean;
}

/** Who owns a worktree: `tern` for a managed worktree, `omp` for an omp-owned worktree, or null for any other worktree. */
export type WorktreeOwner = "tern" | "omp" | null;

/** The type of a managed worktree: a `linked` worktree in the worktree root, or an ovnfs `checkout` of the main checkout. */
export type WorktreeKind = "linked" | "checkout";

/** The `path_conflict` error for `dir`, a path on disk that is not the worktree of `branch`. */
export const pathConflict = (dir: string, branch: string) =>
  new CliError(
    "path_conflict",
    `${dir} exists and is not the worktree of ${branch}`,
    { path: dir }
  );

const OMP_PROFILE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\..*)?$/iu;
const HOME_PREFIX = /^~(?:$|[/\\])/u;

const ompProfileName = (value: string | undefined) => {
  const name = value?.trim();

  if (name === undefined || name === "default") {
    return null;
  }

  return OMP_PROFILE_NAME.test(name) &&
    !name.endsWith(".") &&
    !WINDOWS_RESERVED_NAME.test(name)
    ? name
    : null;
};

const ompOverride = (value: string | null | undefined) => {
  const trimmed = value?.trim();

  if (trimmed === undefined) {
    return null;
  }

  const expanded = HOME_PREFIX.test(trimmed)
    ? userHome() + trimmed.slice(1)
    : trimmed;

  if (!path.isAbsolute(expanded)) {
    return null;
  }

  const dir = path.normalize(expanded);

  return dir.length > 1 && dir.endsWith(path.sep) ? dir.slice(0, -1) : dir;
};

const ompDataRoot = () => {
  const { env } = process;
  const profile = ompProfileName(env.OMP_PROFILE ?? env.PI_PROFILE);
  const baseRoot = path.join(userHome(), envVar("PI_CONFIG_DIR") ?? ".omp");

  const configRoot =
    profile === null ? baseRoot : path.join(baseRoot, "profiles", profile);

  const agentEnv = envVar("PI_CODING_AGENT_DIR");
  const piProfile = ompProfileName(env.PI_PROFILE);

  const profileDerived =
    piProfile !== null &&
    agentEnv === path.join(baseRoot, "profiles", piProfile, "agent");

  const agentOverride =
    profile === null && !profileDerived ? agentEnv : undefined;

  const defaultAgent =
    agentOverride === undefined ||
    path.resolve(agentOverride) === path.join(configRoot, "agent");

  const xdgData = envVar("XDG_DATA_HOME");

  if (
    (process.platform === "linux" || process.platform === "darwin") &&
    defaultAgent &&
    xdgData !== undefined
  ) {
    const appRoot = path.join(xdgData, "omp");

    const xdgRoot =
      profile === null ? appRoot : path.join(appRoot, "profiles", profile);

    if (existsSync(xdgRoot)) {
      return xdgRoot;
    }
  }

  return configRoot;
};

/**
 * The omp worktree root as omp 19.4.0 resolves it: `$OMP_WORKTREE_DIR`, else `base` (the setting `worktree.base`), else `<omp data root>/wt`.
 */
export const ompRootDir = (base: string | null) =>
  ompOverride(process.env.OMP_WORKTREE_DIR) ??
  ompOverride(base) ??
  path.join(ompDataRoot(), "wt");

/**
 * The worktree root: `$TERN_WT_HOME/worktrees`, else the omp worktree root when omp is installed, else `~/.tern-wt/worktrees`.
 * Throws `omp_failed` when omp is installed but its settings cannot be read.
 */
export const worktreeRoot = async () => {
  const own = { dir: path.join(ternWtHome(), "worktrees"), omp: false };

  if (envVar("TERN_WT_HOME") !== undefined) {
    return own;
  }

  const probe = await ompSettings("/");

  if (probe.omp === null) {
    return own;
  }

  if (probe.settings === null) {
    throw new CliError(
      "omp_failed",
      `${probe.warning}; the omp worktree root is unknown`
    );
  }

  return { dir: ompRootDir(probe.settings.base), omp: true };
};

/** The directory name of the worktree of a branch: the branch with every `/` replaced by `-`. */
export const slug = (branch: string) => branch.replaceAll("/", "-");

/** The tern-managed worktree path `<root>/<repoName>/<slug>` of `branch`. */
export const worktreePath = (
  root: WorktreeRoot,
  repoName: string,
  branch: string
) => path.join(root.dir, repoName, slug(branch));

/**
 * Who owns the worktree at `dir`: `tern` at `<root>/<repo>/<slug>`, where `<repo>` is the name of `mainCheckout`, `omp` for each other path
 * in the omp worktree root, else null.
 */
export const worktreeOwner = (
  root: WorktreeRoot,
  mainCheckout: string,
  dir: string
) => {
  const realDir = realpathOfExistingPart(path.resolve(dir));
  const repoDir = path.dirname(realDir);

  if (
    path.dirname(repoDir) === realpathOfExistingPart(path.resolve(root.dir)) &&
    path.basename(repoDir) === path.basename(mainCheckout)
  ) {
    const tern: WorktreeOwner = "tern";

    return tern;
  }

  const owner: WorktreeOwner =
    root.omp && isUnder(realDir, root.dir) ? "omp" : null;

  return owner;
};
