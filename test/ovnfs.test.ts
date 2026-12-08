import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { loadConfig } from '../src/config.ts';
import type { CheckoutMode } from '../src/config.ts';
import { CliError } from '../src/proc.ts';
import {
  checkoutBackend,
  checkoutThen,
  checkoutContaining,
  checkoutMount,
  checkoutName,
  findOvnfs,
  knownCheckouts,
  listCheckouts,
  managedCheckouts,
  openCheckout,
  removeCheckout,
  reusableCheckout,
  sourceDirOf,
} from '../src/ovnfs.ts';
import type { OvnfsCheckout } from '../src/ovnfs.ts';
import { FIXTURE_BIN, git, gitShim, ignoreGlobally, ovnfsLog, rejection, tempDir, tmpRepo, useOvnfs, useSandbox } from './helpers.ts';

const FAKE_OVNFS = path.join(FIXTURE_BIN, 'ovnfs');

/** Makes `TERN_WT_OVNFS` a script that runs the shell `body`. */
const scriptOvnfs = (body: string): string => {
  const file = path.join(tempDir('ovnfs-script'), 'ovnfs');
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  vi.stubEnv('TERN_WT_OVNFS', file);
  return file;
};

/** A checkout record as `ovnfs ls --json` gives it. `isGit` is its `git` field. */
const entry = (name: string, source: string, isGit = true): OvnfsCheckout => ({ git: isGit, name, path: `/m/${name}`, source });

/** Finishes the one checkout of the fake ovnfs, as a left checkout of `main`, on `branch` from `start`, with a branch step that does nothing. */
const finishLeftCheckout = async (main: string, branch: string, start: string): Promise<string> => {
  const [left] = await listCheckouts(FAKE_OVNFS);
  const place = { branch, isNew: false, left: left ?? null, name: `aoyama-${branch}`, ownFetch: false, start };
  return await checkoutThen(FAKE_OVNFS, { root: main, warnings: [] }, place, async () => {});
};

/** A branch step that fails with `gh_failed` and the field `path`. */
const failingStep = async (): Promise<void> => {
  await Promise.reject(new CliError('gh_failed', 'no pull request', { path: '/p' }));
};

describe('ovnfs', () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(findOvnfs, () => {
    it('finds no ovnfs in the sandbox, also with the fake ovnfs on PATH', () => {
      expect(findOvnfs()).toBeNull();
    });

    it('prefers TERN_WT_OVNFS, then ovnfs on PATH', () => {
      vi.stubEnv('TERN_WT_OVNFS', FAKE_OVNFS);
      expect(findOvnfs()).toBe(FAKE_OVNFS);
      vi.stubEnv('TERN_WT_OVNFS', '');
      const dir = tempDir('path');
      writeFileSync(path.join(dir, 'ovnfs'), '#!/bin/sh\n', { mode: 0o755 });
      vi.stubEnv('PATH', `${dir}${path.delimiter}${FIXTURE_BIN}`);
      expect(findOvnfs()).toBe(path.join(dir, 'ovnfs'));
      vi.stubEnv('TERN_WT_OVNFS', undefined);
      expect(findOvnfs()).toBe(path.join(dir, 'ovnfs'));
    });
  });

  describe(checkoutBackend, () => {
    it.each<[CheckoutMode, boolean, string | null]>([
      ['auto', true, FAKE_OVNFS],
      ['linked', true, null],
      ['auto', false, null],
    ])('gives the ovnfs binary for checkout %s with the fake installed: %s', (checkout, installed, expected) => {
      if (installed) {
        useOvnfs();
      }
      expect(checkoutBackend({ ...loadConfig(), checkout })).toBe(expected);
    });
  });

  describe(checkoutName, () => {
    it('joins the folder name of the main checkout and the slug of the branch', () => {
      expect(checkoutName('/src/aoyama', 'feature/x/y')).toBe('aoyama-feature-x-y');
    });
  });

  describe(openCheckout, () => {
    it('opens a checkout at the commit with the ignored files of the main checkout and without its uncommitted changes', async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo('aoyama');
      await ignoreGlobally('.env');
      writeFileSync(path.join(repo.dir, '.env'), 'KEY=1\n');
      writeFileSync(path.join(repo.dir, 'README.md'), 'changed\n');
      const head = await git(repo.dir, 'rev-parse', 'HEAD');
      const sha = head.trim();
      const checkout = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', sha);
      expect(checkout).toBe(path.join(mount, 'aoyama-feature-x'));
      expect(ovnfsLog()).toStrictEqual([`new ${repo.dir} --name aoyama-feature-x --rev ${sha}`]);
      const checkoutHead = await git(checkout, 'rev-parse', 'HEAD');
      expect(checkoutHead.trim()).toBe(sha);
      expect(readFileSync(path.join(checkout, '.env'), 'utf-8')).toBe('KEY=1\n');
      expect(readFileSync(path.join(checkout, 'README.md'), 'utf-8')).toBe('test\n');
    });

    it('gives the last line that ovnfs prints', async () => {
      const bin = scriptOvnfs(String.raw`printf 'progress\n/x/co\n'`);
      await expect(openCheckout(bin, '/src/aoyama', 'aoyama-x', 'abc')).resolves.toBe('/x/co');
    });

    it('fails ovnfs_failed when ovnfs prints no path', async () => {
      const bin = scriptOvnfs('exit 0');
      await expect(openCheckout(bin, '/src/aoyama', 'aoyama-x', 'abc')).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'ovnfs new printed no path' });
    });

    it('fails ovnfs_failed with the message of ovnfs when ovnfs fails', async () => {
      useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', 'new');
      const repo = await tmpRepo('aoyama');
      await expect(openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-x', 'HEAD')).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'fake ovnfs: new failed' });
    });
  });

  describe(listCheckouts, () => {
    it('lists the checkouts that ovnfs opened', async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo('aoyama');
      await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await expect(listCheckouts(FAKE_OVNFS)).resolves.toStrictEqual([{ git: true, name: 'aoyama-feature-x', path: path.join(mount, 'aoyama-feature-x'), source: repo.dir }]);
    });

    it('keeps a checkout that is not a git checkout and drops each entry without the fields it reads', async () => {
      const entries = [
        { git: true, name: 'a', path: '/m/a', source: '/s' },
        { git: false, name: 'b', path: '/m/b', source: '/s' },
        { name: 'c', path: '/m/c', source: '/s' },
        { git: 'true', name: 'd', path: '/m/d', source: '/s' },
        { git: true, name: 1, path: '/m/e', source: '/s' },
        { git: true, name: 'f', path: 1, source: '/s' },
        { git: true, name: 'g', path: '/m/g' },
        'text',
        null,
      ];
      const bin = scriptOvnfs(`echo '${JSON.stringify({ checkouts: entries, snapshots: [] })}'`);
      await expect(listCheckouts(bin)).resolves.toStrictEqual([
        { git: true, name: 'a', path: '/m/a', source: '/s' },
        { git: false, name: 'b', path: '/m/b', source: '/s' },
      ]);
    });

    it('fails ovnfs_failed with the message of ovnfs when ovnfs fails', async () => {
      useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', 'ls');
      await expect(listCheckouts(FAKE_OVNFS)).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'fake ovnfs: ls failed' });
    });

    it.each(['not json', 'null', '[]', '{}', '{"checkouts":{}}'])('fails ovnfs_failed when ovnfs prints %s', async printed => {
      const bin = scriptOvnfs(`echo '${printed}'`);
      await expect(listCheckouts(bin)).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'ovnfs ls --json printed no list of checkouts' });
    });
  });

  describe(knownCheckouts, () => {
    it.each<[CheckoutMode, boolean]>([
      ['linked', true],
      ['auto', false],
    ])('gives no checkout and starts no ovnfs for checkout %s with the fake installed: %s', async (checkout, installed) => {
      if (installed) {
        useOvnfs();
      }
      await expect(knownCheckouts({ ...loadConfig(), checkout })).resolves.toStrictEqual([]);
      expect(ovnfsLog()).toStrictEqual([]);
    });

    it('gives the checkouts of ovnfs for checkout auto', async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo('aoyama');
      await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await expect(knownCheckouts(loadConfig())).resolves.toStrictEqual([{ git: true, name: 'aoyama-feature-x', path: path.join(mount, 'aoyama-feature-x'), source: repo.dir }]);
      expect(ovnfsLog().at(-1)).toBe('ls --json');
    });
  });

  describe(managedCheckouts, () => {
    it('keeps each git checkout named <repo>-… whose source is the main checkout, also through a symbolic link', () => {
      const tmp = tempDir('managed');
      const main = path.join(tmp, 'aoyama');
      const link = path.join(tmp, 'links', 'aoyama');
      const other = path.join(tmp, 'other', 'aoyama');
      mkdirSync(main);
      mkdirSync(other, { recursive: true });
      mkdirSync(path.dirname(link));
      symlinkSync(main, link);
      const kept = [entry('aoyama-x', main), entry('aoyama-y', link)];
      const all = [
        ...kept,
        entry('aoyama-w', main, false),
        entry('fix', main),
        entry('aoyamax-1', main),
        entry('aoyama-z', other),
        entry('aoyama-gone', path.join(tmp, 'gone', 'aoyama')),
      ];
      expect(managedCheckouts(all, main)).toStrictEqual(kept);
      expect(managedCheckouts(all, link)).toStrictEqual(kept);
    });

    it('compares a main checkout and a source that are not on disk', () => {
      const gone = path.join(tempDir('managed'), 'gone', 'aoyama');
      const kept = entry('aoyama-x', gone);
      expect(managedCheckouts([kept, entry('aoyama-y', path.join(gone, 'sub'))], gone)).toStrictEqual([kept]);
    });
  });

  describe(checkoutContaining, () => {
    const first = entry('aoyama-x', '/s');
    const second = entry('aoyama-x2', '/s');

    it.each([
      ['/m/aoyama-x', first],
      ['/m/aoyama-x/src/a', first],
      ['/m/aoyama-x2/b', second],
      ['/m/other', null],
    ])('finds the checkout that holds %s', (dir, expected) => {
      expect(checkoutContaining([first, second], dir)).toStrictEqual(expected);
    });
  });

  describe(sourceDirOf, () => {
    const main = entry('aoyama-a', '/src/aoyama');
    const nested = entry('aoyama-b', '/m/aoyama-a');

    it.each([
      ['/m/plain', '/m/plain'],
      ['/m/aoyama-a/src', '/src/aoyama'],
      ['/m/aoyama-b/src', '/src/aoyama'],
    ])('gives the folder that %s stands for', (dir, expected) => {
      expect(sourceDirOf([main, nested], dir)).toBe(expected);
    });

    it('stops at the first checkout that it reaches again when two records name each other as source', () => {
      expect(sourceDirOf([entry('c1', '/m/c2'), entry('c2', '/m/c1')], '/m/c1/src')).toBe('/m/c1');
    });
  });

  describe(reusableCheckout, () => {
    it('gives a managed checkout on the branch to reuse, a detached managed checkout of the name to finish, else null', async () => {
      useOvnfs();
      const repo = await tmpRepo('aoyama');
      const mine = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-mine', 'HEAD');
      await git(mine, 'switch', '--quiet', '-c', 'feature/mine');
      const left = await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      const all = await listCheckouts(FAKE_OVNFS);
      const [reused, finished] = [all.find(c => c.path === mine), all.find(c => c.path === left)];
      await expect(reusableCheckout(all, repo.dir, 'aoyama-feature-mine', 'feature/mine')).resolves.toStrictEqual({ checkout: reused, finish: false });
      await expect(reusableCheckout(all, repo.dir, 'aoyama-feature-x', 'feature/x')).resolves.toStrictEqual({ checkout: finished, finish: true });
      await expect(reusableCheckout(all, repo.dir, 'aoyama-feature-y', 'feature/y')).resolves.toBeNull();
    });

    it.each([
      ['a checkout of a different folder', (main: string): OvnfsCheckout => entry('aoyama-feature-x', path.join(path.dirname(main), 'other'))],
      ['a checkout that is not a git checkout', (main: string): OvnfsCheckout => entry('aoyama-feature-x', main, false)],
    ])('refuses %s with the name, with path_conflict', async (_name, holder) => {
      const repo = await tmpRepo('aoyama');
      const taken = holder(repo.dir);
      await expect(reusableCheckout([taken], repo.dir, 'aoyama-feature-x', 'feature/x')).rejects.toMatchObject({ code: 'path_conflict', extra: { path: taken.path } });
    });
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
  });

  describe(checkoutMount, () => {
    it('gives the mount that ovnfs status prints', async () => {
      const mount = useOvnfs();
      await expect(checkoutMount(FAKE_OVNFS)).resolves.toBe(mount);
    });

    it('fails with ovnfs_failed and the message of ovnfs when ovnfs status fails', async () => {
      vi.stubEnv('FAKE_OVNFS_FAIL', 'status');
      await expect(checkoutMount(FAKE_OVNFS)).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'fake ovnfs: status failed' });
    });

    it.each(['not json', 'null', '{"mount":7}'])('fails with ovnfs_failed when ovnfs status prints %s', async status => {
      const bin = scriptOvnfs(`printf '%s' '${status}'`);
      await expect(checkoutMount(bin)).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'ovnfs status --json printed no mount' });
    });
  });

  describe(removeCheckout, () => {
    it('removes the checkout with --force and the ovnfs remote of the main checkout', async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo('aoyama');
      await openCheckout(FAKE_OVNFS, repo.dir, 'aoyama-feature-x', 'HEAD');
      await expect(git(repo.dir, 'remote')).resolves.toContain('ovnfs/aoyama-feature-x');
      await removeCheckout(FAKE_OVNFS, 'aoyama-feature-x');
      expect(ovnfsLog().at(-1)).toBe('rm --force aoyama-feature-x');
      expect(existsSync(path.join(mount, 'aoyama-feature-x'))).toBeFalsy();
      await expect(listCheckouts(FAKE_OVNFS)).resolves.toStrictEqual([]);
      await expect(git(repo.dir, 'remote')).resolves.not.toContain('ovnfs/aoyama-feature-x');
    });

    it('fails ovnfs_failed with the message of ovnfs when ovnfs fails', async () => {
      useOvnfs();
      vi.stubEnv('FAKE_OVNFS_FAIL', 'rm');
      await expect(removeCheckout(FAKE_OVNFS, 'aoyama-x')).rejects.toMatchObject({ code: 'ovnfs_failed', message: 'fake ovnfs: rm failed' });
    });
  });
});
