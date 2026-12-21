import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, describe, expect, it } from "vite-plus/test";

const SCRIPT = path.resolve(import.meta.dirname, "../../scripts/check-luau.sh");

const TAMPERED = "tampered types\n";

const COMMIT_URL =
  /^https:\/\/raw\.githubusercontent\.com\/stencil-hq\/tern\/[0-9a-f]{40}\/app\/tern-plugins\/types\/tern\.d\.luau$/u;

const root = mkdtempSync(path.join(realpathSync(tmpdir()), "check-luau-"));

// oxlint-disable-next-line typescript/strict-void-return -- promisify takes the callback API of execFile.
const execFileAsync = promisify(execFile);

const CURL = [
  "#!/bin/sh",
  "for a; do last=$a; done",
  'echo "$last" >> curl.log',
  '[ -n "$BODY" ] || exit 22',
  'while [ "$1" != -o ]; do shift; done',
  'printf %s "$BODY" > "$2"',
  "",
].join("\n");

const getTypes = async (name: string, body: string, old?: string) => {
  const dir = path.join(root, name);
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  writeFileSync(path.join(dir, "a.luau"), "");
  writeFileSync(path.join(dir, "bin", "curl"), CURL, { mode: 0o755 });

  if (old !== undefined) {
    mkdirSync(path.join(dir, "types"));
    writeFileSync(path.join(dir, "types", "tern.d.luau"), old);
  }

  try {
    await execFileAsync("/bin/sh", [SCRIPT, "--types"], {
      cwd: dir,
      env: { BODY: body, PATH: `${path.join(dir, "bin")}:${process.env.PATH}` },
    });
  } catch (error) {
    // SAFETY: the promise rejects with the exit code and the error output when the script exits with a status other than 0.
    const { code, stderr } = error as { code: number; stderr: string };

    return {
      code,
      stderr,
      types: readdirSync(path.join(dir, "types")),
      urls: readFileSync(path.join(dir, "curl.log"), "utf-8").split("\n"),
    };
  }

  return { code: 0 };
};

describe("scripts/check-luau.sh --types", () => {
  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent("refuses Tern types whose sha256 is not the pinned one and keeps no file", async () => {
    const result = await getTypes("tampered", TAMPERED);
    const sum = createHash("sha256").update(TAMPERED).digest("hex");

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      new RegExp(
        `^cannot get the Tern types: \\S+ has sha256 ${sum}, not [0-9a-f]{64}\\n$`,
        "u"
      )
    );
    expect(result.types).toStrictEqual([]);
  });

  it.concurrent("fails with exit 1 and keeps no file when the download fails", async () => {
    await expect(getTypes("offline", "")).resolves.toMatchObject({
      code: 1,
      stderr: "cannot get the Tern types\n",
      types: [],
    });
  });

  it.concurrent("downloads from a commit URL again when the types file has another sha256", async () => {
    const result = await getTypes("stale", "", "old types\n");

    expect(result.urls?.[0]).toMatch(COMMIT_URL);
    expect(result.types).toStrictEqual([]);
  });
});
