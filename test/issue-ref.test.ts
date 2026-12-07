import { describe, expect, it } from 'vite-plus/test';
import { run } from '../src/commands/issue-ref.ts';

describe('issue-ref command', () => {
  it('returns the repository in lowercase for an issue URL', () => {
    expect(run(['https://github.com/ACME/App/issues/42?tab=comments'])).toStrictEqual({ ref: { kind: 'issue', number: '42', repo: 'acme/app' } });
  });

  it('recognizes a pull request URL', () => {
    expect(run(['https://github.com/acme/app/pull/7'])).toStrictEqual({ ref: { kind: 'pr', number: '7', repo: 'acme/app' } });
  });

  it('gives no repository for a bare issue number', () => {
    expect(run(['--', '#342'])).toStrictEqual({ ref: { kind: 'issue', number: '342', repo: null } });
  });

  it.each(['text', '', 'https://github.com/acme/app/issues/0', 'https://github.com/acme/../issues/42'])('returns null for the text %j', text => {
    expect(run([text])).toStrictEqual({ ref: null });
  });

  it.each(['-bad', '- item', '--secret-token-xyz'])('reads the text %j after --', text => {
    expect(run(['--', text])).toStrictEqual({ ref: null });
  });

  it.each([[], ['one', 'two']])('rejects the argument count of %j', (...args) => {
    expect(() => run(args)).toThrow(expect.objectContaining({ code: 'bad_args', message: 'issue-ref needs one issue reference' }));
  });
});
