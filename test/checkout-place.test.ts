import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { PathLike, RmOptions } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { checkoutThen, holdCheckout } from '../src/checkout-place.ts';
import { checkoutName, listCheckouts, openCheckout } from '../src/ovnfs.ts';
import { CliError } from '../src/proc.ts';
import { FIXTURE_BIN, git, gitShim, rejection, tmpRepo, useOvnfs, useSandbox } from './helpers.ts';

/** A hook that runs in `rmSync` before the call, where a second `create` that runs at the same time can remove a stale lock first. */
const race = vi.hoisted(() => ({ beforeRemove: (_path: string): void => {} }));

vi.mock(import('node:fs'), async importOriginal => {
  const fs = await importOriginal();
  return {
    ...fs,
    rmSync: (target: PathLike, options?: RmOptions): void => {
      race.beforeRemove(String(target));
      fs.rmSync(target, options);
    },
  };
});

const FAKE_OVNFS = path.join(FIXTURE_BIN, 'ovnfs');

/** Finishes the one checkout of the fake ovnfs, as a left checkout of `main`, on `branch` from `start`, with a branch step that does nothing. */
const finishLeftCheckout = async (main: string, branch: string, start: string): Promise<string> => {
  const [left] = await listCheckouts(FAKE_OVNFS);
  const place = { branch, isNew: false, left: left ?? null, name: checkoutName(main, branch), ownFetch: false, start };
  return await checkoutThen(FAKE_OVNFS, { root: main, warnings: [] }, place, async () => {});
};

/** A branch step that fails with `gh_failed` and the field `path`. */
const failingStep = async (): Promise<void> => {
  await Promise.reject(new CliError('gh_failed', 'no pull request', { path: '/p' }));
};

/** The lock file of the checkout `name` in the system temp folder of the sandbox. */
const lockOf = (name: string): string => path.join(tmpdir(), 'tern-wt-locks', `${name}.lock`);

/** Writes the lock file of the checkout `name` with the text `holder`, and gives its path. */
const writeLock = (name: string, holder: string): string => {
  const lock = lockOf(name);
  mkdirSync(path.dirname(lock), { recursive: true });
  writeFileSync(lock, holder);
  return lock;
};

/** Work for {@link holdCheckout} that gives `value`. */
const giving =
  <T>(value: () => T) =>
  async (): Promise<T> =>
    await Promise.resolve(value());

describe('checkout place', () => {
  beforeEach(() => {
    useSandbox();
    race.beforeRemove = () => {};
  });

  describe(checkoutThen, () => {
    it('refuses to move the remote-tracking ref of the checkout off a commit that only that ref holds, and tells the user to push that commit', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'only in a remote-tracking ref');
      const only = await git(dir, 'rev-parse', 'HEAD');
      await git(dir, 'update-ref', 'refs/remotes/origin/feature/x', only.trim());
      await git(dir, 'switch', '--quiet', '--detach', 'origin/main');
      const error = await rejection(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x'));
      const hint = `; refs/remotes/origin/feature/x of the checkout holds ${only.trim()}, which refs/remotes/origin/feature/x of the main checkout does not hold: push that commit, then remove ${dir}`;
      expect([error.code, error.message.endsWith(hint), error.message.startsWith(';')]).toStrictEqual(['git_failed', true, false]);
      await expect(git(dir, 'rev-parse', 'refs/remotes/origin/feature/x')).resolves.toBe(only);
    });

    it.each([
      ['holds the ref of the main checkout', 'feature/x'],
      ['has no copy of the ref', 'feature/n'],
    ])('keeps the git error of a failed copy of the start ref as it is when the checkout %s', async (_name, branch) => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await repo.pushBranch('feature/n');
      await gitShim('if [ "$3" = "fetch" ]; then echo "fatal: no fetch" >&2; exit 1; fi');
      await expect(finishLeftCheckout(repo.dir, branch, `origin/${branch}`)).rejects.toMatchObject({ code: 'git_failed', message: 'fatal: no fetch' });
      expect(existsSync(dir)).toBeTruthy();
    });

    it('sets the local branch of the checkout to the local branch of the main checkout, also when the two are apart', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await git(repo.dir, 'branch', 'feature/l');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-l', 'HEAD');
      await git(dir, 'switch', '--quiet', 'feature/l');
      await git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'pushed elsewhere');
      await git(dir, 'push', '--quiet', 'origin', 'HEAD:refs/heads/backup');
      await git(dir, 'switch', '--quiet', '--detach');
      await git(repo.dir, 'switch', '--quiet', 'feature/l');
      await git(repo.dir, 'commit', '--quiet', '--allow-empty', '-m', 'main work');
      await git(repo.dir, 'switch', '--quiet', 'main');
      await expect(finishLeftCheckout(repo.dir, 'feature/l', 'feature/l')).resolves.toBe(dir);
      await expect(git(dir, 'rev-parse', 'HEAD')).resolves.toBe(await git(repo.dir, 'rev-parse', 'refs/heads/feature/l'));
    });

    it('keeps the code and the fields of a failed step, and names the recovery of a checkout that it could not remove', async () => {
      const mount = useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', 'rm');
      const repo = await tmpRepo('aoyama');
      const place = { branch: 'feature/x', isNew: false, left: null, name: 'aoyama-feature-x', ownFetch: false, start: 'HEAD' };
      await expect(checkoutThen(FAKE_OVNFS, { root: repo.dir, warnings: [] }, place, failingStep)).rejects.toMatchObject({
        code: 'gh_failed',
        extra: { path: '/p' },
        message: `no pull request; checkout aoyama-feature-x not removed: fake ovnfs: rm failed; run create again to finish it, or remove ${path.join(mount, 'aoyama-feature-x')}`,
      });
    });

    it('finishes a left checkout while the main checkout has a stash entry', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      writeFileSync(path.join(repo.dir, 'README.md'), 'stashed in the main checkout\n');
      await git(repo.dir, 'stash', 'push', '--quiet');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await expect(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x')).resolves.toBe(dir);
    });

    it('moves the remote-tracking ref of the checkout off a commit that the main checkout holds, after a force push of the branch', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      const rebased = await git(repo.dir, 'commit-tree', 'HEAD^{tree}', '-m', 'rebased');
      await git(repo.dir, 'push', '--quiet', '--force', 'origin', `${rebased.trim()}:refs/heads/feature/x`);
      await git(repo.dir, 'fetch', '--quiet', 'origin');
      await expect(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x')).resolves.toBe(dir);
      await expect(git(dir, 'rev-parse', 'refs/remotes/origin/feature/x')).resolves.toBe(rebased);
    });
  });

  describe(holdCheckout, () => {
    it('refuses the checkout to a second holder while the first one works, and removes the lock when the work ends, also on a failure', async () => {
      const lock = lockOf('aoyama-feature-x');
      const inner = await holdCheckout('aoyama-feature-x', async name => {
        expect(readFileSync(lock, 'utf-8')).toBe(String(process.pid));
        return await rejection(
          holdCheckout(
            name,
            giving(() => 'second'),
          ),
        );
      });
      expect(inner).toMatchObject({ code: 'path_conflict', extra: { path: lock }, message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process ${process.pid}` });
      await expect(holdCheckout('aoyama-feature-x', failingStep)).rejects.toMatchObject({ code: 'gh_failed' });
      expect(existsSync(lock)).toBeFalsy();
    });

    it.each([
      ['a process that ended', String(spawnSync(process.execPath, ['-e', '']).pid)],
      ['no process', 'none'],
      ['no process id, as a create that stopped before it wrote the file leaves', ''],
      ['the process group id 0', '0'],
      ['the process id -1, which signals every process', '-1'],
    ])('takes over a stale lock that names %s', async (_name, holder) => {
      const lock = writeLock('aoyama-feature-x', holder);
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => readFileSync(lock, 'utf-8')),
        ),
      ).resolves.toBe(String(process.pid));
      expect(existsSync(lock)).toBeFalsy();
    });

    it('takes over a stale lock that a second create removes first', async () => {
      const lock = writeLock('aoyama-feature-x', 'none');
      race.beforeRemove = file => {
        if (file === lock) {
          race.beforeRemove = () => {};
          rmSync(lock);
        }
      };
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'taken'),
        ),
      ).resolves.toBe('taken');
    });

    it('gives the result of the work when the lock is gone before the work ends', async () => {
      const lock = lockOf('aoyama-feature-x');
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => {
            rmSync(lock);
            return 'done';
          }),
        ),
      ).resolves.toBe('done');
    });

    it('refuses a lock that names a live process of another user, and keeps that lock', async () => {
      const lock = writeLock('aoyama-feature-x', '1');
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject({
        code: 'path_conflict',
        message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process 1`,
      });
      expect(readFileSync(lock, 'utf-8')).toBe('1');
    });

    it('throws the error of the file system when it cannot write the lock', async () => {
      const lock = lockOf('aoyama-feature-x');
      mkdirSync(path.dirname(lock), { recursive: true });
      chmodSync(path.dirname(lock), 0o500);
      try {
        await expect(
          holdCheckout(
            'aoyama-feature-x',
            giving(() => 'held'),
          ),
        ).rejects.toMatchObject({ code: 'EACCES' });
      } finally {
        chmodSync(path.dirname(lock), 0o700);
      }
    });
  });
});
