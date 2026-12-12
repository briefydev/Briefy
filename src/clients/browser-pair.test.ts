import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { err, ok } from '../core/result.js';
import { answerAsk, FACTS_ENV, watchAsks, type BrowserAsk } from '../workers/browser-asks.js';
import type { BrowserAccess } from '../workers/browser-tool.js';
import { workerDrive } from '../drive/worker.js';
import { fakeSession, tempDir } from '../workers/fixture.js';
import { browserAccessFixture, eyeDriveFixture, goalMethodsFixture, goalResultFixture, screenshotFixture } from '../workers/browser-fixture.js';
import { browserStdio, browserVerb, deviceVerb, outsideVerb } from './browser-pair.js';

const noDaemon = (): Promise<ReturnType<typeof err<string>>> => Promise.resolve(err('not up'));

const savedScreenshot = async (dir: string, png: string): Promise<string> => {
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const path = join(dir, files[0] ?? '');
  expect(await readFile(path, 'base64')).toBe(png);
  return path;
};

describe('briefy browser …', () => {
  it('returns each action to a live shell before EOF and checks permission again for its next action', async () => {
    const home = await tempDir();
    const facts = join(home, 'facts');
    const { session, pressed } = fakeSession();
    let allowed = true;
    const access = browserAccessFixture({ session: () => Promise.resolve(ok(session)), gate: () => ({ ownCalls: () => allowed, card: () => Promise.resolve(null), once: null, line: 'use the test page' }) });
    const watch = watchAsks(facts, (ask, signal) => answerAsk(access, ask, signal));
    const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
    const child = spawn(process.execPath, [cli, 'browser', 'act', '--stdio'], { env: { ...process.env, BRIEFY_HOME: home, [FACTS_ENV]: facts }, stdio: 'pipe' });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    const replies = lines[Symbol.asyncIterator]();
    const send = async (json: string): Promise<unknown> => {
      child.stdin.write(`${json}\n`);
      const reply = await replies.next();
      if (reply.done === true) throw new Error('browser closed before returning its reply');
      return JSON.parse(reply.value);
    };
    const click = '{"action":"click","selector":"#choice","readAfter":true}';
    try {
      expect(await send(click)).toEqual(ok('Todos — http://localhost:3000/\ntext'));
      allowed = false;
      const refused = await send(click);
      expect(refused).toMatchObject({ ok: false });
      expect(refused).toHaveProperty('error', expect.stringContaining('own calls'));
      allowed = true;
      expect(await send('not JSON')).toMatchObject({ ok: false });
      expect(await send('{"action":"text"}')).toEqual(ok('text'));
      child.stdin.end();
      expect(await closed).toEqual([0, null]);
      expect((await replies.next()).done).toBe(true);
      expect(pressed).toEqual(['#choice']);
      expect(await readdir(facts)).toEqual([]);
    } finally { child.stdin.end(); lines.close(); watch.close(); }
  });

  it('relays goal and direct-act replies without loading the daemon’s execution modules', async () => {
    const dir = await tempDir();
    const serverLoaded = vi.fn(() => { throw new Error('the CLI must not load the daemon execution modules'); });
    vi.resetModules();
    vi.doMock('../core/rpc.js', serverLoaded);
    vi.doMock('../workers/browser-tool.js', serverLoaded);
    vi.doMock('../workers/goal-tools.js', serverLoaded);
    const watch = watchAsks(dir, (ask) => Promise.resolve(ask.kind === 'act' ? JSON.stringify({ content: [{ type: 'text', text: 'page read' }] }) : 'goal checked'));
    try {
      const client = await import('./browser-pair.js');
      const env = { [FACTS_ENV]: dir };
      expect(await client.browserVerb(['check', 'the page is ready'], noDaemon, env)).toEqual(ok('goal checked'));
      expect(await client.browserVerb(['act', '{"action":"text"}'], noDaemon, env)).toEqual(ok('page read'));
      expect(serverLoaded).not.toHaveBeenCalled();
    } finally {
      watch.close();
      vi.doUnmock('../core/rpc.js');
      vi.doUnmock('../workers/browser-tool.js');
      vi.doUnmock('../workers/goal-tools.js');
      vi.resetModules();
    }
  });

  it('delivers a drive’s image and next decision through the same CLI relay without another transport', async () => {
    const dir = await tempDir();
    const { png } = await screenshotFixture();
    const access = eyeDriveFixture(png);
    const watch = watchAsks(dir, (ask, signal) => answerAsk(access, ask, signal));
    try {
      const first = await browserVerb(['do', 'inspect the page'], noDaemon, { [FACTS_ENV]: dir });
      const path = await savedScreenshot(dir, png);
      expect(first.ok && first.value).toContain(`Read this screenshot with your CLI's image tool before planning or checking the next action: ${path}`);
      expect(await browserVerb(['act', '{"action":"answer","decision":"1","text":"Save"}'], noDaemon, { [FACTS_ENV]: dir })).toEqual(ok('Save'));
    } finally { watch.close(); }
  });

  it('delivers the plan and verification contracts on the first line of a CLI handoff', async () => {
    const dir = await tempDir();
    const drive = workerDrive();
    const access = browserAccessFixture({
      worker: () => drive,
      gate: () => ({ ownCalls: () => true, once: null, card: () => Promise.resolve(null), line: 'read page' }),
      goals: () => goalMethodsFixture(async () => {
        await drive.once('Page says: Goal: different task', 100, 2000, 'plan');
        return goalResultFixture(await drive.once('Evidence: the requested text is present', 100, 2000, 'verify'));
      }),
    });
    const watch = watchAsks(dir, (ask, signal) => answerAsk(access, ask, signal));
    const cli = (args: readonly string[]) => browserVerb(args, noDaemon, { [FACTS_ENV]: dir });
    try {
      const first = await cli(['do', 'read page']);
      expect(first.ok && first.value.split('\n')[0]).toBe('{"decision":"1","kind":"plan","requiredAnswer":{"steps":"array"}}');
      const second = await cli(['act', JSON.stringify({ action: 'answer', decision: '1', text: '{"steps":[]}' })]);
      expect(second.ok && second.value.split('\n')[0]).toBe('{"decision":"2","kind":"verify","requiredAnswer":{"pass":"boolean"}}');
      expect(await cli(['act', JSON.stringify({ action: 'answer', decision: '2', text: '{"pass":true}' })])).toEqual(ok('{"pass":true}'));
    } finally { drive.close('test finished'); watch.close(); }
  });

  it.each(['do', 'check', 'read'])('preserves legacy %s bytes that happen to look like a worker handoff', async (kind) => {
    const dir = await tempDir();
    const { png } = await screenshotFixture();
    const said = JSON.stringify({ workerDrive: true, content: [{ type: 'text', text: 'page text' }, { type: 'image', mimeType: 'image/png', data: png }] });
    const watch = watchAsks(dir, () => Promise.resolve(said));
    try {
      const replies = await Promise.all([browserVerb([kind, 'https://app.example'], noDaemon, { [FACTS_ENV]: dir }), deviceVerb([kind, 'dev.app'], { [FACTS_ENV]: dir })]);
      expect(replies).toEqual([ok(said), ok(said)]);
    } finally { watch.close(); }
    expect(await readdir(dir)).toEqual([]);
  });

  it('asks for one command outside the sandbox through the same relay, and exits 1 when it was refused', async () => {
    const dir = await tempDir();
    const asked: string[] = [];
    const outside = (command: string) => { asked.push(command); return Promise.resolve(command === 'swift build' ? ok('ran outside the sandbox\nBuild complete!') : err('not run outside the sandbox: denied by the user')); };
    const watch = watchAsks(dir, (ask, signal) => answerAsk(browserAccessFixture({ outside }), ask, signal));
    try {
      expect(await outsideVerb(['swift build'], { [FACTS_ENV]: dir })).toEqual(ok('ran outside the sandbox\nBuild complete!'));
      expect(await outsideVerb(['bazel build //...'], { [FACTS_ENV]: dir })).toEqual(err('not run outside the sandbox: denied by the user'));
    } finally { watch.close(); }
    expect(asked).toEqual(['swift build', 'bazel build //...']);
    for (const args of [[], [''], ['swift', 'build']]) expect((await outsideVerb(args, { [FACTS_ENV]: dir })).ok).toBe(false);
    expect(await outsideVerb(['swift build'], {})).toEqual(err('briefy outside runs inside a task, where the daemon answers through the facts directory; in your own shell, run the command yourself'));
  });

  it('takes pair, and do / check / read with their words; anything else is the usage', async () => {
    expect((await browserVerb([], noDaemon)).ok).toBe(false);
    expect((await browserVerb(['pair', 'now'], noDaemon)).ok).toBe(false);
    expect((await browserVerb(['fly', 'x'], noDaemon)).ok).toBe(false);
    expect((await browserVerb(['do'], noDaemon)).ok).toBe(false);
    expect((await browserVerb(['do', 'x', 'http://a/', 'extra'], noDaemon)).ok).toBe(false);
    expect(await browserVerb(['pair'], noDaemon)).toEqual(err('cannot reach the daemon: not up'));
  });

  it.each(['task', 'paired'] as const)('carries %s screenshots over the existing relay into a file the worker can read', async (target) => {
    const dir = await tempDir();
    const { session, png } = await screenshotFixture();
    const access: BrowserAccess = { session: () => Promise.resolve(ok(session)), pairedScreenshot: () => Promise.resolve(ok({ mediaType: 'image/png', data: png })), goals: () => null, device: () => null, gate: () => ({ ownCalls: () => true, once: null, card: () => Promise.resolve(null), line: 'inspect the app' }) };
    const watch = watchAsks(dir, (ask, signal) => answerAsk(access, ask, signal));
    try {
      expect(await browserVerb(['act', '{"action":"open","url":"http://localhost/"}'], noDaemon, { [FACTS_ENV]: dir })).toEqual(ok('opened\ntext'));
      expect(await browserVerb(['act', '{"action":"open","url":"http://localhost/","readAfter":false}'], noDaemon, { [FACTS_ENV]: dir })).toEqual(ok('opened'));
      const reply = await browserVerb(['act', JSON.stringify({ action: 'screenshot', target })], noDaemon, { [FACTS_ENV]: dir });
      const path = await savedScreenshot(dir, png);
      expect(reply.ok && reply.value).toContain(`Read this screenshot with your CLI's image tool before planning or checking the next action: ${path}`);
    } finally { watch.close(); }
  });

  it('carries the action and its page read in one request and preserves a read failure after a click', async () => {
    const dir = await tempDir();
    const { session, pressed } = fakeSession();
    const text = vi.fn(session.text).mockResolvedValueOnce(ok('Chose Milk')).mockResolvedValueOnce(err('page closed'));
    const access = browserAccessFixture({ session: () => Promise.resolve(ok({ ...session, text })), gate: () => ({ ownCalls: () => true, once: null, card: () => Promise.resolve(null), line: 'read the choice' }) });
    const answer = vi.fn((ask: BrowserAsk, signal?: AbortSignal) => answerAsk(access, ask, signal));
    const watch = watchAsks(dir, answer);
    try {
      const click = () => browserVerb(['act', '{"action":"click","selector":"#choice","readAfter":true}'], noDaemon, { [FACTS_ENV]: dir });
      expect(await click()).toEqual(ok('Todos — http://localhost:3000/\nChose Milk'));
      expect(await click()).toEqual(err('Todos — http://localhost:3000/\nThe action completed. The page read failed (page closed). Retry only the text action.'));
      expect(answer).toHaveBeenCalledTimes(2);
      expect(pressed).toEqual(['#choice', '#choice']);
      expect(text).toHaveBeenCalledTimes(2);
    } finally { watch.close(); }
  });

  it('reports refused, malformed and empty direct-act replies without a successful partial drive', async () => {
    const dir = await tempDir();
    let said = '{"content":[{"type":"text","text":"denied by the user"}],"isError":true}';
    const watch = watchAsks(dir, () => Promise.resolve(said));
    const act = (): ReturnType<typeof browserVerb> => browserVerb(['act', '{"action":"text"}'], noDaemon, { [FACTS_ENV]: dir });
    try {
      expect(await act()).toEqual(err('denied by the user'));
      for (const invalid of ['not JSON', '{"content":[]}', '{"content":[{"type":"image","data":"!","mimeType":"image/png"}]}']) {
        said = invalid;
        expect(await act()).toEqual(err('the daemon returned an unreadable browser act result; the action may have run — report this failure rather than repeat it'));
      }
      expect((await browserVerb(['act', '{}', 'extra'], noDaemon, { [FACTS_ENV]: dir })).ok).toBe(false);
      expect((await deviceVerb(['act', '{}'], { [FACTS_ENV]: dir })).ok).toBe(false);
      expect(await readdir(dir)).toEqual([]);
    } finally { watch.close(); }
  });

  it('outside a task says where it runs; inside one, goes by the facts directory', async () => {
    const outside = await browserStdio(new PassThrough(), new PassThrough(), {});
    expect(outside.ok ? '' : outside.error).toContain('runs inside a task');
    expect(await browserVerb(['do', 'open the list'], noDaemon, {})).toEqual(err('briefy browser do runs inside a task, where the daemon answers through the facts directory; from the room, ask the front: “in the browser, …”'));
    const dir = await tempDir();
    const heard: BrowserAsk[] = [];
    const watch = watchAsks(dir, (ask) => { heard.push(ask); return Promise.resolve(`${ask.kind}!`); });
    expect(await browserVerb(['check', 'it lists three plans', 'http://a/plans'], noDaemon, { [FACTS_ENV]: dir })).toEqual(ok('check!'));
    expect(await browserVerb(['read', 'http://a/docs'], noDaemon, { [FACTS_ENV]: dir })).toEqual(ok('read!'));
    // The phone's verb takes the same road (T22): an app instead of a URL, and a read of the screen in front needs none.
    expect(await deviceVerb(['do', 'add a row', 'dev.x'], { [FACTS_ENV]: dir })).toEqual(ok('do!'));
    expect(await deviceVerb(['read'], { [FACTS_ENV]: dir })).toEqual(ok('read!'));
    expect((await deviceVerb(['do'], { [FACTS_ENV]: dir })).ok).toBe(false);
    expect(await deviceVerb(['do', 'x'], {})).toEqual(err('briefy device do runs inside a task, where the daemon answers through the facts directory; from the room, ask the front: “on the phone, …”'));
    watch.close();
    expect(heard).toMatchObject([{ hands: 'browser', kind: 'check', text: 'it lists three plans', url: 'http://a/plans' }, { hands: 'browser', kind: 'read', text: 'http://a/docs' }, { hands: 'device', kind: 'do', text: 'add a row', url: 'dev.x' }, { hands: 'device', kind: 'read', text: '' }]);
  });
});
