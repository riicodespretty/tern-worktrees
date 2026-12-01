import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { CommandModule } from '../src/cli.ts';
import { commandLoader, main } from '../src/cli.ts';
import { CliError, must } from '../src/proc.ts';
import type { Sandbox } from './helpers.ts';
import { contract, gitShim, managedPath, REPO_DIR, spawnCli, tempDir, tmpRepo, useSandbox } from './helpers.ts';

interface Envelope {
  error: { code: string; message: string };
}

const envelope = (code: string, message: string): string => `${JSON.stringify({ error: { code, message } })}\n`;

const parseEnvelope = (stdout: string): Envelope =>
  // SAFETY: main prints the error envelope as one JSON line.
  JSON.parse(stdout) as Envelope;

const fixtures = commandLoader(
  async name =>
    // SAFETY: each module in `fixtures/commands/` exports `run(args)`.
    (await import(`./fixtures/commands/${name}.ts`)) as CommandModule,
);

const COMMANDS = readdirSync(path.join(REPO_DIR, 'src', 'commands')).map(file => path.basename(file, '.ts'));

const fakeBun = (home: string, folder: string, marker: string): string => {
  const dir = path.join(home, folder);
  mkdirSync(dir, { recursive: true });
  const bun = path.join(dir, 'bun');
  writeFileSync(bun, `#!/bin/sh\nprintf '%s\\n%s\\n' "$0" "$PATH" > '${marker}'\n`, { mode: 0o755 });
  return bun;
};

const runShim = (home: string): number | null =>
  spawnSync(path.join(REPO_DIR, 'bin', 'tern-wt'), ['resolve', '/tmp'], { encoding: 'utf-8', env: { ...process.env, HOME: home, PATH: '/usr/bin:/bin' } }).status;

let sandbox: Sandbox;

describe('cli', () => {
  beforeEach(() => {
    sandbox = useSandbox();
  });

  describe(commandLoader, () => {
    it.each(['Resolve', '../cli', 'resolve.ts', 'nope1', '1nope', 'new_repo', ''])('never imports the name %j', async name => {
      const imported: string[] = [];
      const load = commandLoader(async moduleName => {
        imported.push(moduleName);
        return await fixtures('throw-error');
      });
      await expect(load(name)).rejects.toThrow(new CliError('bad_args', `unknown command ${name}`));
      expect(imported).toStrictEqual([]);
    });
  });

  describe(main, () => {
    it('prints the result of a command as one JSON line', async () => {
      const repo = await tmpRepo('demo');
      await expect(main(['resolve', repo.dir])).resolves.toStrictEqual({
        code: 0,
        stderr: '',
        stdout: `${JSON.stringify({ repos: [{ dir: repo.dir, name: 'demo', owner: null, root: repo.dir }] })}\n`,
      });
    });

    it('rejects an unknown command name as bad_args', async () => {
      await expect(main(['nope'])).resolves.toStrictEqual({ code: 1, stderr: 'unknown command nope\n', stdout: envelope('bad_args', 'unknown command nope') });
    });

    it('rejects an empty argv as an unknown command', async () => {
      await expect(main([])).resolves.toStrictEqual({ code: 1, stderr: 'unknown command \n', stdout: envelope('bad_args', 'unknown command ') });
    });

    it.each(COMMANDS)('loads %s and turns an unknown option into bad_args', async name => {
      const result = await main([name, '--nope']);
      const { error } = parseEnvelope(result.stdout);
      expect([result.code, error.code]).toStrictEqual([1, 'bad_args']);
      expect(error.message).toContain("'--nope'");
    });

    it('accepts the argv of each plugin call in the argv contract', async () => {
      vi.stubEnv('HOME', tempDir('home'));
      const vars = { branch: 'x', dir: sandbox.tmp, nameWithOwner: 'me/app', pr: '7', repo: sandbox.tmp, visibility: 'private', worktree: managedPath('x', 'app') };
      // SAFETY: `argv.json` maps the name of each plugin call to its arguments, a list of strings.
      const calls = Object.entries(contract('argv', vars) as Record<string, string[]>);
      const rejected = await Promise.all(
        calls.map(async ([name, argv]) => {
          const { stdout } = await main(argv);
          // SAFETY: main prints one JSON line, and on a failure that line is the error envelope.
          const { error } = JSON.parse(stdout) as Partial<Envelope>;
          return error?.code === 'bad_args' ? `${name}: ${error.message}` : null;
        }),
      );
      expect(rejected.filter(line => line !== null)).toStrictEqual([]);
    });

    it('fails every command with config_invalid on an invalid options file', async () => {
      writeFileSync(path.join(sandbox.pluginData, 'config.json'), JSON.stringify({ teardown: 'all' }));
      const results = await Promise.all([main(['resolve', '/tmp']), main(['nope'])]);
      expect(results.map(result => [result.code, parseEnvelope(result.stdout).error.code])).toStrictEqual([
        [1, 'config_invalid'],
        [1, 'config_invalid'],
      ]);
      expect(parseEnvelope(results[0]?.stdout ?? '').error.message).toContain('teardown: expected one of');
    });

    it('reports a command module that fails to load as unknown', async () => {
      await expect(main(['broken'], fixtures)).resolves.toStrictEqual({ code: 1, stderr: 'unknown command broken\n', stdout: envelope('bad_args', 'unknown command broken') });
    });

    it('puts the extra fields of a CliError into the envelope', async () => {
      await expect(main(['throw-cli-error'], fixtures)).resolves.toStrictEqual({
        code: 1,
        stderr: 'taken\n',
        stdout: `${JSON.stringify({ error: { code: 'path_conflict', message: 'taken', path: '/x' } })}\n`,
      });
    });

    it('reports any other error as git_failed', async () => {
      await expect(main(['throw-error'], fixtures)).resolves.toStrictEqual({ code: 1, stderr: 'boom\n', stdout: envelope('git_failed', 'boom') });
    });

    it('reports a thrown non-error as git_failed', async () => {
      await expect(main(['throw-non-error'], fixtures)).resolves.toStrictEqual({ code: 1, stderr: 'plain\n', stdout: envelope('git_failed', 'plain') });
    });

    it('keeps a TypeError that is not from parseArgs as git_failed', async () => {
      await expect(main(['throw-type-error'], fixtures)).resolves.toStrictEqual({ code: 1, stderr: 'odd\n', stdout: envelope('git_failed', 'odd') });
    });

    it('runs the bin/tern-wt shim end to end', () => {
      expect([spawnCli(['resolve', '/tmp']), spawnCli(['nope'])]).toStrictEqual([
        { status: 0, stderr: '', stdout: `${JSON.stringify({ repos: [{ dir: '/tmp', name: null, owner: null, root: null }] })}\n` },
        { status: 1, stderr: 'unknown command nope\n', stdout: envelope('bad_args', 'unknown command nope') },
      ]);
    });

    it('keeps the PATH of the caller ahead of the fallback dirs of the shim', async () => {
      const gitPath = await must(['sh', '-c', 'command -v git'], 'git_failed');
      const realGit = gitPath.trim();
      const home = tempDir('home');
      const fallbackBin = path.join(home, '.local', 'bin');
      mkdirSync(fallbackBin, { recursive: true });
      writeFileSync(path.join(fallbackBin, 'git'), `#!/bin/sh\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
      const marker = path.join(tempDir('marker'), 'ran');
      vi.stubEnv('HOME', home);
      await gitShim(`: > '${marker}'`);
      expect(spawnCli(['resolve', '/tmp']).status).toBe(0);
      expect(existsSync(marker)).toBeTruthy();
    });

    describe('without Bun on the PATH of the caller', () => {
      it.skipIf(existsSync('/opt/homebrew/bin/bun'))('prefers ~/.bun/bin/bun to a mise shim', () => {
        const home = tempDir('home');
        const marker = path.join(tempDir('marker'), 'ran');
        const bun = fakeBun(home, '.bun/bin', marker);
        fakeBun(home, '.local/share/mise/shims', marker);
        expect(runShim(home)).toBe(0);
        expect(readFileSync(marker, 'utf-8').split('\n')[0]).toBe(bun);
      });

      it.skipIf(existsSync('/opt/homebrew/bin/bun'))('uses the mise shim when it is the only Bun, and puts the shims last on PATH', () => {
        const home = tempDir('home');
        const marker = path.join(tempDir('marker'), 'ran');
        const shim = fakeBun(home, '.local/share/mise/shims', marker);
        expect(runShim(home)).toBe(0);
        const [ran, pathLine] = readFileSync(marker, 'utf-8').split('\n');
        expect(ran).toBe(shim);
        expect(pathLine?.endsWith(`:${home}/.local/share/mise/shims`)).toBeTruthy();
      });
    });
  });
});
