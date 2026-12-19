import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * Tells if a whole segment of the relative path `entry` is in `segments`.
 *
 * @param entry - The relative path with segments that `/` splits.
 * @param segments - The segment names to look for.
 * @returns True when a whole segment of `entry` is in `segments`.
 */
export const hasSegmentIn = (entry: string, segments: readonly string[]) =>
  entry.split("/").some((segment) => segments.includes(segment));

const readFolder = (folder: string) => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return null;
  }
};

/**
 * The files and symbolic links in `folder` (relative to `dir`, ends with `/`) at each depth, as paths relative to `dir`. It follows no symbolic
 * link, and it skips each entry with a name in `skipped`. A nested repository, and a folder that it cannot read, is one entry: the folder.
 *
 * @param dir - The base directory for all relative paths.
 * @param folder - The folder to read, relative to `dir`, with a `/` at the end.
 * @param skipped - The entry names to skip at each depth.
 * @returns The paths of the files and symbolic links, relative to `dir`.
 */
export const filesIn = (dir: string, folder: string, ...skipped: string[]) => {
  const entries = readFolder(path.join(dir, folder));

  if (entries === null || entries.some((entry) => entry.name === ".git")) {
    return [folder];
  }

  return entries.flatMap((entry) => {
    const relative = `${folder}${entry.name}`;

    if (skipped.includes(entry.name)) {
      return [];
    }

    if (entry.isDirectory()) {
      const nested: string[] = filesIn(dir, `${relative}/`, ...skipped);

      return nested;
    }

    return entry.isFile() || entry.isSymbolicLink() ? [relative] : [];
  });
};
