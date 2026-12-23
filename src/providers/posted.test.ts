// Words Briefy posts for a person: a secret in one is hidden where it stands, and what names a repo, a branch or a
// commit goes as it is.
import { afterEach, describe, expect, it } from 'vitest';
import { useKeptOut } from '../core/secrets.js';
import { postedArgs, postedJson } from './posted.js';

const TOKEN = `ghp_${'a'.repeat(36)}`;
const KNOWN = 'correct-Horse-9-battery-staple';
const MARK = '<!-- briefy -->';

afterEach(() => { useKeptOut([]); });

describe('words posted for a person', () => {
  it('hides a secret in a title, a body, a subject and an API field, and says so there', () => {
    useKeptOut([{ said: 'the value of DB_PASSWORD', value: KNOWN }]);
    expect(postedArgs(['pr', 'create', '--title', `use ${KNOWN}`, '--body', `it met ${TOKEN} once`])).toEqual(['pr', 'create', '--title', 'use [secret hidden]', '--body', 'it met [secret hidden] once']);
    expect(postedArgs(['pr', 'merge', '--subject', TOKEN])).toEqual(['pr', 'merge', '--subject', '[secret hidden]']);
    expect(postedArgs(['api', '-f', `body=no ${TOKEN}`, '-f', `b=no ${KNOWN}`])).toEqual(['api', '-f', 'body=no [secret hidden]', '-f', 'b=no [secret hidden]']);
  });

  it('leaves what names a thing, and words with no secret, as they are', () => {
    useKeptOut([{ said: 'the value of DEPLOY_REPO', value: 'someone/some-long-repo' }]);
    const args = ['pr', 'create', '--repo', 'someone/some-long-repo', '--head', 'fix/x', '--title', 'Fix x', '--body', 'Fixes x.', '-f', 'query=query { x }'];
    expect(postedArgs(args)).toEqual(args);
  });

  it('keeps Briefy’s own mark after a private key with no end line', () => {
    const opened = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
    expect(postedArgs(['--body', `see ${opened}\nabc ${MARK}`])).toEqual(['--body', `see [secret hidden] ${MARK}`]);
    for (const marks of [`${MARK}${MARK}`, `${MARK}\n${MARK}\n`, ' -->']) expect(postedArgs(['--body', `x${marks}`])).toEqual(['--body', `x${marks}`]);
  });

  it('hides a secret in each body a file posts, never in a path', () => {
    const at = `src/${TOKEN}.ts`;
    expect(JSON.parse(postedJson({ body: TOKEN, comments: [{ path: at, line: 1, body: `a "${TOKEN}"` }] }))).toEqual({ body: '[secret hidden]', comments: [{ path: at, line: 1, body: 'a "[secret hidden]"' }] });
  });
});
