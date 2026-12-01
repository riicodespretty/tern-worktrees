import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { guardWorkToLose } from '../src/work-to-lose.ts';
import { git, logGitCalls, nestedSubmodules, readLog, rejection, tempDir, useSandbox } from './helpers.ts';

/** Adds a linked worktree of the main checkout `dir` at a new folder, with its submodules initialized at each depth. Returns its folder. */
const linkedWorktree = async (dir: string, ...flags: string[]): Promise<string> => {
  const checkout = tempDir('feature');
  await git(dir, 'worktree', 'add', '--quiet', ...flags, checkout);
  await git(checkout, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '--recursive');
  return checkout;
};

describe('work to lose with submodules', () => {
  beforeEach(() => {
    useSandbox();
  });

  describe('commits that the main checkout records', () => {
    it('retains nested release history recorded in the main checkout without fetched tags', async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, 'outer');
      const inner = path.join(outer, 'inner');
      await git(inner, 'commit', '--quiet', '--allow-empty', '-m', 'release one');
      await git(inner, 'tag', 'v1');
      await git(inner, 'commit', '--quiet', '--allow-empty', '-m', 'release two');
      await git(inner, 'tag', 'v2');
      await git(outer, 'commit', '--quiet', '-am', 'pin inner release');
      await git(dir, 'commit', '--quiet', '-am', 'pin outer release');
      await git(inner, 'tag', '-d', 'v1', 'v2');
      await expect(guardWorkToLose(dir, 'recreating', dir, [])).resolves.toStrictEqual([]);
      await expect(guardWorkToLose(dir, { removing: dir }, dir, [])).resolves.toStrictEqual([]);
    });

    it('uses the recorded outer commit even when the main submodule checkout has advanced', async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, 'outer');
      const inner = path.join(outer, 'inner');
      const checkout = await linkedWorktree(dir, '--detach');
      await git(inner, 'commit', '--quiet', '--allow-empty', '-m', 'private release');
      const commit = await git(inner, 'rev-parse', '--short', 'HEAD');
      await git(outer, 'commit', '--quiet', '-am', 'pin private release');
      await git(path.join(checkout, 'outer'), 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', outer, 'HEAD');
      await git(path.join(checkout, 'outer', 'inner'), 'fetch', '--quiet', '--no-tags', inner, 'HEAD');
      await git(path.join(checkout, 'outer', 'inner'), 'checkout', '--quiet', 'FETCH_HEAD');
      await git(path.join(checkout, 'outer'), 'commit', '--quiet', '-am', 'pin private inner');
      await git(checkout, 'commit', '--quiet', '-am', 'pin private outer');
      const error = await rejection(guardWorkToLose(checkout, 'recreating', dir, []));
      expect(error.extra.files).toContain(`outer/inner: unpushed ${commit.trim()}`);
    });

    it('checks submodules below ordinary directories', async () => {
      const dir = await nestedSubmodules();
      await git(dir, 'mv', 'outer', 'nested-outer');
      await git(dir, 'commit', '--quiet', '-am', 'move submodule');
      mkdirSync(path.join(dir, 'vendor'));
      await git(dir, 'mv', 'nested-outer', 'vendor/outer');
      await git(path.join(dir, 'vendor', 'outer'), 'commit', '--quiet', '--allow-empty', '-m', 'private release');
      await git(dir, 'commit', '--quiet', '-am', 'nest submodule');
      await expect(guardWorkToLose(dir, 'recreating', dir, [])).resolves.toStrictEqual([]);
    });

    it('allows a clean linked worktree with pushed submodules when main has an unborn HEAD', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '--detach');
      await git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/unborn');
      await expect(guardWorkToLose(checkout, 'recreating', dir, [])).resolves.toStrictEqual([]);
    });

    it('allows an older clean worktree when main records submodule objects it has not fetched', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '--detach');
      await git(path.join(dir, 'outer', 'inner'), 'commit', '--quiet', '--allow-empty', '-m', 'new inner');
      await git(path.join(dir, 'outer'), 'commit', '--quiet', '-am', 'pin new inner');
      await git(dir, 'commit', '--quiet', '-am', 'pin new outer');
      await expect(guardWorkToLose(checkout, 'recreating', dir, [])).resolves.toStrictEqual([]);
    });

    it('reads the main checkout only with ls-tree and cat-file -e, and fetches nothing in a submodule', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '--detach');
      const log = await logGitCalls();
      await expect(guardWorkToLose(checkout, { removing: dir }, dir, [])).resolves.toStrictEqual([]);
      const calls = readLog(log);
      const inMain = calls.filter(call => call.startsWith(`-C ${dir} `) || call.startsWith(`-C ${dir}/`));
      expect(inMain.map(call => call.split(' ').slice(2, 4).join(' ')).toSorted()).toStrictEqual([
        'cat-file -e',
        'cat-file -e',
        'ls-tree --format=%(objectname)',
        'ls-tree --format=%(objectname)',
      ]);
      expect(calls.join('\n')).not.toMatch(/ls-remote|fetch/u);
    });
  });

  describe('commits that the main checkout does not keep', () => {
    it('does not trust gitlinks added only in another worktree, including nested submodules', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '--detach');
      await git(dir, 'switch', '--quiet', '--detach', 'HEAD~1');
      const inner = path.join(checkout, 'outer', 'inner');
      await git(inner, 'commit', '--quiet', '--allow-empty', '-m', 'private nested release');
      const commit = await git(inner, 'rev-parse', '--short', 'HEAD');
      await git(path.join(checkout, 'outer'), 'commit', '--quiet', '-am', 'pin nested release');
      await git(checkout, 'commit', '--quiet', '-am', 'pin outer release');
      const error = await rejection(guardWorkToLose(checkout, 'recreating', dir, []));
      expect(error.code).toBe('dirty_worktree');
      expect(error.extra.files).toContain(`outer/inner: unpushed ${commit.trim()}`);
    });

    it('keeps a submodule commit whose only object copy is in the worktree after main merges its gitlink', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '-b', 'feature');
      const outer = path.join(checkout, 'outer');
      await git(outer, 'commit', '--quiet', '--allow-empty', '-m', 'private release');
      const commit = await git(outer, 'rev-parse', '--short', 'HEAD');
      await git(checkout, 'commit', '--quiet', '-am', 'pin private release');
      await git(dir, 'merge', '--quiet', 'feature');
      await expect(guardWorkToLose(checkout, 'recreating', dir, [])).rejects.toMatchObject({ code: 'dirty_worktree', extra: { files: [`outer: unpushed ${commit.trim()}`] } });
    });

    it('keeps a nested commit whose object is missing from main even after main checks out the outer gitlink', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '-b', 'feature');
      const outer = path.join(checkout, 'outer');
      const inner = path.join(outer, 'inner');
      writeFileSync(path.join(inner, 'private.txt'), 'worktree-only nested work\n');
      await git(inner, 'add', 'private.txt');
      await git(inner, 'commit', '--quiet', '-m', 'private nested work');
      const commit = await git(inner, 'rev-parse', '--short', 'HEAD');
      const object = await git(inner, 'rev-parse', 'HEAD');
      await git(outer, 'commit', '--quiet', '-am', 'pin nested work');
      await git(checkout, 'commit', '--quiet', '-am', 'pin outer work');
      await git(dir, 'merge', '--quiet', 'feature');
      await git(path.join(dir, 'outer'), '-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-recurse-submodules', outer, 'HEAD');
      await git(dir, '-c', 'protocol.file.allow=always', '-c', 'fetch.recurseSubmodules=false', 'submodule', 'update', '--init');
      await expect(git(path.join(dir, 'outer', 'inner'), 'cat-file', '-e', `${object.trim()}^{commit}`)).rejects.toThrow(/Not a valid object name/u);
      const error = await rejection(guardWorkToLose(checkout, 'recreating', dir, []));
      expect(error.code).toBe('dirty_worktree');
      expect(error.extra.files).toContain(`outer/inner: unpushed ${commit.trim()}`);
    });

    it('does not use a ref named null when main records no submodule history', async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, '--detach');
      const inner = path.join(checkout, 'outer', 'inner');
      await git(inner, 'commit', '--quiet', '--allow-empty', '-m', 'private inner');
      const commit = await git(inner, 'rev-parse', '--short', 'HEAD');
      await git(inner, 'tag', 'null');
      const outer = path.join(checkout, 'outer');
      await git(outer, 'commit', '--quiet', '-am', 'pin private inner');
      await git(outer, 'tag', 'null');
      await git(checkout, 'commit', '--quiet', '-am', 'pin outer');
      await git(path.join(dir, 'outer'), 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', outer, 'refs/tags/null:refs/tags/null');
      await git(path.join(dir, 'outer', 'inner'), 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', inner, 'refs/tags/null:refs/tags/null');
      await git(dir, 'switch', '--quiet', '--detach', 'HEAD~1');
      const error = await rejection(guardWorkToLose(checkout, 'recreating', dir, []));
      expect(error.extra.files).toContain(`outer/inner: unpushed ${commit.trim()}`);
    });
  });
});
