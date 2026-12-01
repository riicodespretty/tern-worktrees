import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { run } from '../src/commands/resolve.ts';
import { cliJson, contract, git, logGitCalls, readLog, tempDir, tmpRepo, useSandbox } from './helpers.ts';

describe('resolve command', () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(run, () => {
    it('resolves a repo dir, a worktree dir and a plain dir', async () => {
      const repo = await tmpRepo('aoyama');
      await git(repo.dir, 'remote', 'set-url', 'origin', 'git@github.com:virtusize/aoyama.git');
      const worktree = path.join(tempDir('wt'), 'feature-x');
      await git(repo.dir, 'worktree', 'add', '--quiet', '-b', 'feature/x', worktree);
      const local = await tmpRepo('local');
      const plain = tempDir('plain');
      await expect(run([repo.dir, worktree, plain, local.dir, repo.dir])).resolves.toStrictEqual({
        repos: [
          { dir: repo.dir, name: 'aoyama', owner: 'virtusize', root: repo.dir },
          { dir: worktree, name: 'aoyama', owner: 'virtusize', root: repo.dir },
          { dir: plain, name: null, owner: null, root: null },
          { dir: local.dir, name: 'local', owner: null, root: local.dir },
          { dir: repo.dir, name: 'aoyama', owner: 'virtusize', root: repo.dir },
        ],
      });
    });

    it('answers resolve through the CLI main function with the contract fixture', async () => {
      const repo = await tmpRepo('app');
      await expect(cliJson(['resolve', repo.dir])).resolves.toStrictEqual(contract('resolve', { repo: repo.dir }));
    });

    it('resolves a dir that starts with ~/ and gives it back as passed', async () => {
      const repo = await tmpRepo('app');
      vi.stubEnv('HOME', path.dirname(repo.dir));
      await expect(run(['~/app'])).resolves.toStrictEqual({
        repos: [{ dir: '~/app', name: 'app', owner: null, root: repo.dir }],
      });
    });

    it('resolves ~ alone as the home directory', async () => {
      const repo = await tmpRepo('app');
      vi.stubEnv('HOME', repo.dir);
      await expect(run(['~'])).resolves.toStrictEqual({
        repos: [{ dir: '~', name: 'app', owner: null, root: repo.dir }],
      });
    });

    it('runs git once per distinct dir', async () => {
      const log = await logGitCalls();
      const plain = tempDir('plain');
      await run([plain, plain, plain]);
      expect(readLog(log)).toHaveLength(1);
    });

    it('gives an empty list without dirs', async () => {
      await expect(run([])).resolves.toStrictEqual({ repos: [] });
    });

    it('rejects options', async () => {
      await expect(run(['--nope'])).rejects.toMatchObject({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' });
    });
  });
});
