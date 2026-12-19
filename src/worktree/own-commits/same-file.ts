import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

import { filesIn } from "@/git/folder-files.ts";

const COMPARE_CHUNK = 64 * 1024;

const readChunk = (fd: number, buffer: Buffer) => {
  let filled = 0;

  for (;;) {
    const count = readSync(fd, buffer, filled, buffer.length - filled, null);

    if (count === 0) {
      return filled;
    }

    filled += count;
  }
};

const notRegularFile = (file: string) => {
  try {
    return !lstatSync(file).isFile();
  } catch {
    return true;
  }
};

/**
 * Tells if two regular files have the same bytes. It reads them chunk by chunk and stops at the first difference. A path that is missing,
 * or that is not a regular file, is not the same.
 *
 * @param left - The path of the first file.
 * @param right - The path of the second file.
 * @returns True when the two are regular files with the same bytes.
 */
export const sameFile = (left: string, right: string) => {
  if ([left, right].some(notRegularFile)) {
    return false;
  }

  const leftFd = openSync(left, "r");

  try {
    const rightFd = openSync(right, "r");

    try {
      const [leftChunk, rightChunk] = [
        Buffer.alloc(COMPARE_CHUNK),
        Buffer.alloc(COMPARE_CHUNK),
      ];

      for (;;) {
        const leftCount = readChunk(leftFd, leftChunk);
        const rightCount = readChunk(rightFd, rightChunk);

        if (
          !leftChunk
            .subarray(0, leftCount)
            .equals(rightChunk.subarray(0, rightCount))
        ) {
          return false;
        }

        if (leftCount < COMPARE_CHUNK) {
          return true;
        }
      }
    } finally {
      closeSync(rightFd);
    }
  } finally {
    closeSync(leftFd);
  }
};

/**
 * The files at `relative` in `dir`: the path of a file, or each file of a folder. A missing path gives none. A path that it cannot
 * read is one entry `<relative>/`.
 *
 * @param dir - The folder that `relative` is in.
 * @param relative - The path to list, relative to `dir`.
 * @returns The files, relative to `dir`.
 */
export const filesAt = (dir: string, relative: string) => {
  try {
    const stat = lstatSync(path.join(dir, relative), { throwIfNoEntry: false });

    if (!stat) {
      return [];
    }

    return stat.isDirectory() ? filesIn(dir, `${relative}/`) : [relative];
  } catch (error) {
    // SAFETY: node:fs throws a Node error, which has an optional string `code`.
    return (error as NodeJS.ErrnoException).code === "ENOTDIR"
      ? []
      : [`${relative}/`];
  }
};
