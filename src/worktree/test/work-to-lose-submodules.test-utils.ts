import { ALLOW_FILE_PROTOCOL, git, tempDir } from "@test/sandbox.test-utils.ts";

/**
 * Adds a linked worktree of the main checkout `dir` at a new folder, with its submodules initialized at each depth. Returns its folder.
 *
 * @param dir - The folder of the main checkout.
 * @param flags - The flags that `git worktree add` gets before the new folder.
 * @returns The folder of the new linked worktree.
 */
export const linkedWorktree = async (
  dir: string,
  ...flags: string[]
): Promise<string> => {
  const checkout = tempDir("feature");
  await git(dir, "worktree", "add", "--quiet", ...flags, checkout);
  await git(
    checkout,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "update",
    "--init",
    "--recursive"
  );

  return checkout;
};
