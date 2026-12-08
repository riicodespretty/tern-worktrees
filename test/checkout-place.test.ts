import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { PathLike, RmOptions } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { finishLeft, holdCheckout, openCheckoutThen } from '../src/checkout-place.ts';
import { listCheckouts, openCheckout } from '../src/ovnfs.ts';
import { CliError, run } from '../src/proc.ts';
import { FIXTURE_BIN, git, gitShim, rejection, tempDir, tmpRepo, useOvnfs, useSandbox } from './helpers.ts';

/** The file system calls that {@link race} can run code before. */
type FsCall = 'link' | 'read' | 'rename' | 'rm';

/** A hook that runs before a file system call, where a second `create` that runs at the same time can change the lock first. */
const race = vi.hoisted(() => ({ before: (_call: FsCall, _path: string): void => {} }));

vi.mock(import('node:fs'), async importOriginal => {
  const fs = await importOriginal();
  return {
    ...fs,
    linkSync: (existing: PathLike, target: PathLike): void => {
      race.before('link', String(target));
      fs.linkSync(existing, target);
    },
    // SAFETY: the mock passes each argument on to `readFileSync`, so it keeps each overload of it.
    readFileSync: ((file: PathLike, options?: BufferEncoding) => {
      race.before('read', String(file));
      return fs.readFileSync(file, options);
    }) as typeof fs.readFileSync,
    renameSync: (from: PathLike, to: PathLike): void => {
      race.before('rename', String(from));
      fs.renameSync(from, to);
    },
    rmSync: (target: PathLike, options?: RmOptions): void => {
      race.before('rm', String(target));
      fs.rmSync(target, options);
    },
  };
});

/** The text of the lock that the running process `pid` holds: its process id, then its start time as `ps` gives it. */
const holderText = async (pid: number): Promise<string> => {
  const ps = await run(['ps', '-o', 'lstart=', '-p', String(pid)]);
  return `${pid}\n${ps.stdout.trim()}`;
};

/** Runs `effect` before the first call `call` on `file`, one time. */
const onceBefore = (call: FsCall, file: string, effect: () => void): void => {
  race.before = (seen, target) => {
    if (seen === call && target === file) {
      race.before = () => {};
      effect();
    }
  };
};

const FAKE_OVNFS = path.join(FIXTURE_BIN, 'ovnfs');

/** Finishes the one checkout of the fake ovnfs, as a left checkout of `main`, on `branch` from `start`, with a branch step that does nothing. Gives the warnings. */
const finishLeftCheckout = async (main: string, branch: string, start: string): Promise<string[]> => {
  const [left] = await listCheckouts(FAKE_OVNFS);
  return await finishLeft(main, left.path, { branch, isNew: false, ownFetch: false, start }, async () => {});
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
    race.before = () => {};
  });

  describe(finishLeft, () => {
    it('refuses to move the remote-tracking ref of the checkout off a commit that only that ref holds while origin cannot be read, and tells the user to push that commit', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'only in a remote-tracking ref');
      const only = await git(dir, 'rev-parse', 'HEAD');
      await git(dir, 'update-ref', 'refs/remotes/origin/feature/x', only.trim());
      await git(dir, 'switch', '--quiet', '--detach', 'origin/main');
      await git(dir, 'remote', 'set-url', 'origin', path.join(tempDir('gone'), 'origin.git'));
      const error = await rejection(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x'));
      const hint = `; refs/remotes/origin/feature/x of the checkout holds ${only.trim()}, which refs/remotes/origin/feature/x of the main checkout does not hold: push that commit, then remove ${dir}`;
      expect(error.code).toBe('git_failed');
      expect(error.message.slice(-hint.length)).toBe(hint);
      expect(error.message.slice(0, -hint.length)).toContain('[rejected]');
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
      await expect(finishLeftCheckout(repo.dir, 'feature/l', 'feature/l')).resolves.toStrictEqual([]);
      await expect(git(dir, 'rev-parse', 'HEAD')).resolves.toBe(await git(repo.dir, 'rev-parse', 'refs/heads/feature/l'));
    });

    it('finishes a left checkout while the main checkout has a stash entry', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      writeFileSync(path.join(repo.dir, 'README.md'), 'stashed in the main checkout\n');
      await git(repo.dir, 'stash', 'push', '--quiet');
      await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await expect(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x')).resolves.toStrictEqual([]);
    });

    it('finishes a left checkout of a repository with no origin after the main checkout commits on', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await git(repo.dir, 'remote', 'remove', 'origin');
      await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await git(repo.dir, 'commit', '--quiet', '--allow-empty', '-m', 'later');
      await expect(finishLeftCheckout(repo.dir, 'feature/x', 'main')).resolves.toStrictEqual([]);
    });

    it('moves the remote-tracking ref of the checkout off a commit that the main checkout holds, after a force push of the branch', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      await repo.pushBranch('feature/x');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      const rebased = await git(repo.dir, 'commit-tree', 'HEAD^{tree}', '-m', 'rebased');
      await git(repo.dir, 'push', '--quiet', '--force', 'origin', `${rebased.trim()}:refs/heads/feature/x`);
      await git(repo.dir, 'fetch', '--quiet', 'origin');
      await expect(finishLeftCheckout(repo.dir, 'feature/x', 'origin/feature/x')).resolves.toStrictEqual([]);
      await expect(git(dir, 'rev-parse', 'refs/remotes/origin/feature/x')).resolves.toBe(rebased);
    });

    it('runs only the branch step for a branch step that gets its own commits, and gives no warning', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      const dir = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-pr-7', 'HEAD');
      const ran: string[] = [];
      const step = async (at: string): Promise<void> => {
        ran.push(at);
        await git(at, 'switch', '--quiet', '-c', 'pr-7');
      };
      await expect(finishLeft(repo.dir, dir, { branch: 'pr-7', isNew: false, ownFetch: true, start: 'no-such-ref' }, step)).resolves.toStrictEqual([]);
      expect(ran).toStrictEqual([dir]);
    });
  });

  describe(openCheckoutThen, () => {
    it('keeps the code and the fields of a failed step, and names the recovery of a checkout that it could not remove', async () => {
      const mount = useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', 'rm');
      const repo = await tmpRepo('aoyama');
      await expect(openCheckoutThen(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD', failingStep)).rejects.toMatchObject({
        code: 'gh_failed',
        extra: { path: '/p' },
        message: `no pull request; checkout aoyama-feature-x not removed: fake ovnfs: rm failed; run create again to finish it, or remove ${path.join(mount, 'aoyama-feature-x')}`,
      });
    });

    it.each([
      ['removes the checkout', ''],
      ['cannot remove the checkout', 'rm'],
    ])('throws an error of the step that is not a CliError as it is when it %s', async (_name, fail) => {
      const mount = useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', fail);
      const repo = await tmpRepo('aoyama');
      const thrown = new Error('step broke');
      const step = async (): Promise<void> => {
        await Promise.reject(thrown);
      };
      await expect(openCheckoutThen(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD', step)).rejects.toBe(thrown);
      expect(existsSync(path.join(mount, 'aoyama-feature-x'))).toBe(fail === 'rm');
    });
  });

  describe(holdCheckout, () => {
    it('refuses the checkout to a second holder while the first one works, and removes the lock when the work ends, also on a failure', async () => {
      const lock = lockOf('aoyama-feature-x');
      const inner = await holdCheckout('aoyama-feature-x', async name => {
        expect(readFileSync(lock, 'utf-8')).toBe(await holderText(process.pid));
        return await rejection(
          holdCheckout(
            name,
            giving(() => 'second'),
          ),
        );
      });
      expect(inner).toMatchObject({ code: 'path_conflict', extra: { path: lock }, message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process ${process.pid}` });
      await expect(holdCheckout('aoyama-feature-x', failingStep)).rejects.toMatchObject({ code: 'gh_failed' });
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
    });

    const ended = spawnSync(process.execPath, ['-e', '']).pid;

    it.each([
      ['a process that ended', `${ended}\nMon Jan  1 00:00:00 2001`],
      ['a process that ended, with no start time', `${ended}\n`],
      ['a process id that a different process now has', `${process.pid}\nMon Jan  1 00:00:00 2001`],
      ['a process id with no start time', String(process.pid)],
      ['no process', 'none'],
      ['no process id', ''],
      ['the process group id 0', '0'],
      ['the process id -1, which signals every process', '-1'],
    ])('takes over a stale lock that names %s', async (_name, holder) => {
      const lock = writeLock('aoyama-feature-x', holder);
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => readFileSync(lock, 'utf-8')),
        ),
      ).resolves.toBe(await holderText(process.pid));
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
    });

    it.each([
      ['reads', 'read'],
      ['moves', 'rename'],
    ] as const)('takes over a stale lock that a second create removes before this one %s it', async (_name, call) => {
      const lock = writeLock('aoyama-feature-x', 'none');
      onceBefore(call, lock, () => {
        rmSync(lock);
      });
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'taken'),
        ),
      ).resolves.toBe('taken');
    });

    it('writes the whole text of the lock before the lock file appears', async () => {
      const lock = lockOf('aoyama-feature-x');
      const before: string[] = [];
      onceBefore('link', lock, () => {
        const dir = path.dirname(lock);
        before.push(String(existsSync(lock)), ...readdirSync(dir).map(file => readFileSync(path.join(dir, file), 'utf-8')));
      });
      await holdCheckout(
        'aoyama-feature-x',
        giving(() => 'held'),
      );
      expect(before).toStrictEqual(['false', await holderText(process.pid)]);
    });

    it('gives one holder when a second create takes over the same stale lock first, and keeps the lock of that create', async () => {
      const lock = writeLock('aoyama-feature-x', 'none');
      const first = await holderText(1);
      onceBefore('rename', lock, () => {
        writeFileSync(lock, first);
      });
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'second'),
        ),
      ).rejects.toMatchObject({ code: 'path_conflict', message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process 1` });
      expect(readFileSync(lock, 'utf-8')).toBe(first);
      expect(readdirSync(path.dirname(lock))).toStrictEqual(['aoyama-feature-x.lock']);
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

    it('gives the result of the work when the lock goes while this create removes it', async () => {
      const lock = lockOf('aoyama-feature-x');
      const work = giving(() => {
        onceBefore('rm', lock, () => {
          rmSync(lock);
        });
        return 'done';
      });
      await expect(holdCheckout('aoyama-feature-x', work)).resolves.toBe('done');
    });

    it('leaves a lock that a different holder wrote after the work removed the lock of this create', async () => {
      const lock = lockOf('aoyama-feature-x');
      const other = await holderText(1);
      await holdCheckout(
        'aoyama-feature-x',
        giving(() => {
          rmSync(lock);
          writeFileSync(lock, other);
        }),
      );
      expect(readFileSync(lock, 'utf-8')).toBe(other);
    });

    it('refuses a lock that names a live process of another user with its start time, and keeps that lock', async () => {
      const live = await holderText(1);
      const lock = writeLock('aoyama-feature-x', live);
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject({
        code: 'path_conflict',
        message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process 1`,
      });
      expect(readFileSync(lock, 'utf-8')).toBe(live);
    });

    it('reads the start time of the holder with the ps on PATH', async () => {
      const bin = tempDir('ps');
      writeFileSync(path.join(bin, 'ps'), '#!/bin/sh\necho "  Mon Jan  1 00:00:00 2001"\n', { mode: 0o755 });
      vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
      writeLock('aoyama-feature-x', `${ended}\nMon Jan  1 00:00:00 2001`);
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject({ code: 'path_conflict' });
    });

    it('throws an error of the file system other than an existing lock', async () => {
      const lock = lockOf('aoyama-feature-x');
      onceBefore('link', lock, () => {
        throw Object.assign(new Error('disk failed'), { code: 'EIO' });
      });
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject({ code: 'EIO' });
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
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

  describe('the lock of a checkout under races', () => {
    it.each([
      [
        'gives path_conflict when a third create takes the lock',
        (): void => {
          writeFileSync(lockOf('aoyama-feature-x'), 'third');
        },
        { code: 'path_conflict' },
      ],
      [
        'throws the error of the file system',
        (): never => {
          throw Object.assign(new Error('disk failed'), { code: 'EIO' });
        },
        { code: 'EIO' },
      ],
    ])('%s before it puts back the lock of a second create, and removes the moved lock', async (_name, effect, expected) => {
      const lock = writeLock('aoyama-feature-x', 'none');
      onceBefore('rename', lock, () => {
        writeFileSync(lock, 'second');
        onceBefore('link', lock, effect);
      });
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject(expected);
      expect(readdirSync(path.dirname(lock)).filter(file => file !== 'aoyama-feature-x.lock')).toStrictEqual([]);
    });

    it('names the lock file when a third create takes the lock before the put-back, and keeps the lock of that create', async () => {
      const lock = writeLock('aoyama-feature-x', 'none');
      onceBefore('rename', lock, () => {
        writeFileSync(lock, 'second');
        onceBefore('link', lock, () => {
          writeFileSync(lock, 'third');
        });
      });
      await expect(
        holdCheckout(
          'aoyama-feature-x',
          giving(() => 'held'),
        ),
      ).rejects.toMatchObject({ extra: { path: lock }, message: `${lock} holds the checkout aoyama-feature-x for a different tern-wt process` });
      expect(readFileSync(lock, 'utf-8')).toBe('third');
    });

    it('gives the result of the work when the lock goes before this create reads it to remove it', async () => {
      const lock = lockOf('aoyama-feature-x');
      const work = giving(() => {
        onceBefore('read', lock, () => {
          rmSync(lock);
        });
        return 'done';
      });
      await expect(holdCheckout('aoyama-feature-x', work)).resolves.toBe('done');
    });

    it('throws an error of the file system other than a missing lock when it reads the lock to remove it', async () => {
      const lock = lockOf('aoyama-feature-x');
      const work = giving(() => {
        onceBefore('read', lock, () => {
          throw Object.assign(new Error('disk failed'), { code: 'EIO' });
        });
        return 'done';
      });
      await expect(holdCheckout('aoyama-feature-x', work)).rejects.toMatchObject({ code: 'EIO' });
    });
  });
});
