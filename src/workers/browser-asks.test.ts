import { NO_CLOCK } from '../drive/clock.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PTY } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { ANSWERS_ENV, answerAsk, askThroughDir, FACTS_ENV, factsEnv, STILL_ON_IT, watchAsks, type BrowserAsk } from './browser-asks.js';
import type { BrowserAccess } from './browser-tool.js';
import { fakeSession, tempDir, until } from './fixture.js';
import { NO_GOALS } from './goal-tools.js';
import { workerDrive } from '../drive/worker.js';
import { answersOf, writeWhole } from './hooks.js';
import { stoodInPlace, workerFolders } from './jail-written-fixture.js';
import * as hooks from './hooks.js';
import type { Goals } from '../browser/goals.js';
import { browserAccessFixture, goalMethodsFixture, goalResultFixture } from './browser-fixture.js';

const WAIT_MS = 2000;

type AnswerEvents = { readonly published: readonly string[]; readonly emit: () => Promise<void>; readonly close: () => void };
type WaitingAsk = { readonly result: ReturnType<typeof askThroughDir>; readonly done: () => void; readonly stop: AbortController; readonly request: string; readonly answer: (text: string) => void };
type AnswerRelay = { readonly dir: string; readonly events: readonly AnswerEvents[]; readonly start: (text: string, options?: Parameters<typeof askThroughDir>[2]) => WaitingAsk };

/** Real atomic files with controlled notifications: an event must finish without a polling tick. */
const withAnswerEvents = async (run: (relay: AnswerRelay) => Promise<void>): Promise<void> => {
  const dir = await tempDir();
  const events: AnswerEvents[] = [];
  const pending: WaitingAsk[] = [];
  const watched = vi.spyOn(hooks, 'watchNamed').mockImplementation((_root, list, handle) => {
    const close = vi.fn();
    events.push({ published: readdirSync(dir), emit: async () => { for (const name of await list()) await handle(name); }, close });
    return { close };
  });
  const start: AnswerRelay['start'] = (text, options) => {
    const before = new Set(readdirSync(dir));
    const stop = new AbortController();
    const done = vi.fn();
    const result = askThroughDir(dir, { hands: 'browser', kind: 'read', text }, { ...options, signal: stop.signal });
    void result.then(done);
    const request = readdirSync(dir).find((name) => !before.has(name));
    if (request === undefined) throw new Error('the ask was not published');
    const held = { result, done, stop, request, answer: (reply: string): void => {
      mkdirSync(answersOf(dir), { recursive: true });
      writeWhole(join(answersOf(dir), request.replace(/\.json$/, '.answer.json')), reply);
      rmSync(join(dir, request));
    } };
    pending.push(held);
    return held;
  };
  vi.useFakeTimers();
  try { await run({ dir, events, start }); }
  finally {
    pending.forEach((ask) => { ask.stop.abort(); });
    await Promise.all(pending.map((ask) => ask.result));
    watched.mockRestore();
    vi.useRealTimers();
  }
};

describe('answer file notifications', () => {
  it('listens before publication and wakes only the matching answer, without a polling tick', async () => withAnswerEvents(async ({ dir, events, start }) => {
    const first = start('first');
    const second = start('second');
    expect(events.map((event) => event.published)).toEqual([[], [first.request]]);
    first.answer('first answer');
    for (const event of events) await event.emit();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.done).toHaveBeenCalledExactlyOnceWith(ok('first answer'));
    expect(second.done).not.toHaveBeenCalled();
    expect(events[0]?.close).toHaveBeenCalledTimes(1);
    expect(events[1]?.close).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([second.request]);
    second.answer('second answer');
    await events[1]?.emit();
    expect(await second.result).toEqual(ok('second answer'));
    expect(vi.getTimerCount()).toBe(0);
  }));

  it('still consumes an answer when its notification is lost', async () => withAnswerEvents(async ({ events, start }) => {
    const ask = start('lost event');
    ask.answer('found by the poll');
    await vi.advanceTimersToNextTimerAsync();
    expect(await ask.result).toEqual(ok('found by the poll'));
    expect(ask.done).toHaveBeenCalledTimes(1);
    expect(events[0]?.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  }));

  it.each(['abort', 'timeout'] as const)('releases the watch and pending wait on %s', async (reason) => withAnswerEvents(async ({ dir, events, start }) => {
    const ask = start('unfinished', { waitMs: 1 });
    const removed = vi.spyOn(ask.stop.signal, 'removeEventListener');
    if (reason === 'abort') ask.stop.abort();
    else await vi.advanceTimersToNextTimerAsync();
    expect(await ask.result).toEqual({ ok: false, error: reason === 'abort' ? 'the browser ask was taken back before the daemon answered' : 'the daemon did not answer the browser ask in time — is it running, with the extension paired?' });
    expect(removed).toHaveBeenCalledTimes(1);
    removed.mockRestore();
    expect(events[0]?.close).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  }));

  it('releases all waiting resources before handing a drive back to its worker', async () => withAnswerEvents(async ({ events, start }) => {
    const handoff = vi.fn(() => {
      expect(events[0]?.close).toHaveBeenCalledTimes(1);
      expect(removed).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      return Promise.resolve(ok('continued'));
    });
    const ask = start('handoff', { handoff });
    const removed = vi.spyOn(ask.stop.signal, 'removeEventListener');
    ask.answer(JSON.stringify({ replyTo: ask.request, reply: { workerDrive: true, content: [{ type: 'text', text: 'continue this drive' }] } }));
    await events[0]?.emit();
    expect(await ask.result).toEqual(ok('continued'));
    await events[0]?.emit();
    ask.stop.abort();
    expect(handoff).toHaveBeenCalledTimes(1);
    removed.mockRestore();
  }));
});

describe('askThroughDir · watchAsks', () => {
  it('does not write or admit a request that was already cancelled', async () => {
    const dir = await tempDir();
    const answer = vi.fn(() => Promise.resolve('not admitted'));
    const watch = watchAsks(dir, answer);
    const stop = new AbortController();
    stop.abort();
    try {
      expect(await askThroughDir(dir, { hands: 'browser', kind: 'read', text: 'https://example.com' }, { signal: stop.signal })).toEqual({ ok: false, error: 'the browser ask was taken back before the daemon answered' });
      expect(readdirSync(dir)).toEqual([]);
      expect(answer).toHaveBeenCalledTimes(0);
    } finally { watch.close(); }
  });

  it('carries an ask into the directory and the answer back from the folder its jail only reads, and leaves nothing in its own', async () => {
    const dir = await tempDir();
    const heard: BrowserAsk[] = [];
    const watch = watchAsks(dir, (ask) => { heard.push(ask); return Promise.resolve(`done: ${ask.text}`); });
    const answered = await askThroughDir(dir, { hands: 'browser', kind: 'do', text: 'open the list', url: 'http://127.0.0.1:1/' });
    expect(answered).toEqual(ok('done: open the list'));
    expect(heard).toMatchObject([{ hands: 'browser', kind: 'do', text: 'open the list', url: 'http://127.0.0.1:1/' }]);
    await until(() => readdirSync(dir).length === 0, WAIT_MS);
    expect(readdirSync(dir)).toEqual([]);
    watch.close();
  });

  it('takes its answer from the folder its jail only reads, never from a file left beside the ask', async () => {
    const dir = await tempDir(), answers = await tempDir();
    const watch = watchAsks(dir, (ask) => {
      const beside = String(ask.replyTo).replace(/\.json$/u, '.answer.json');
      writeFileSync(join(dir, beside), 'left there');
      return Promise.resolve('the daemon’s');
    });
    try {
      expect(await askThroughDir(dir, { hands: 'browser', kind: 'read', text: 'http://x' }, { waitMs: WAIT_MS })).toEqual(ok('the daemon’s'));
      // The folder is the one its environment names.
      expect((await askThroughDir(dir, { hands: 'browser', kind: 'read', text: 'http://x' }, { waitMs: 300, answers })).ok).toBe(false);
      expect(factsEnv(dir)).toEqual({ [FACTS_ENV]: dir, [ANSWERS_ENV]: answersOf(dir) });
    } finally { watch.close(); }
  });

  it('answers a file it cannot read with the usage, and times out without a daemon', async () => {
    const dir = await tempDir();
    const watch = watchAsks(dir, () => Promise.resolve('never'));
    writeFileSync(join(dir, 'browser-bad.json'), '{"kind":"fly"}');
    const answer = join(answersOf(dir), 'browser-bad.answer.json');
    expect(await until(() => existsSync(answer) && readdirSync(dir).length === 0, WAIT_MS)).toBe(true);
    expect(readFileSync(answer, 'utf8')).toContain('briefy could not read the ask');
    watch.close();
    const alone = await tempDir();
    const late = await askThroughDir(alone, { hands: 'browser', kind: 'read', text: 'http://x' }, { waitMs: 120 });
    expect(late).toEqual({ ok: false, error: 'the daemon did not answer the browser ask in time — is it running, with the extension paired?' });
    expect(readdirSync(alone)).toEqual([]);
    // A run outside the sandbox has no browser or extension in it, and is not told it does.
    const outside = await askThroughDir(alone, { hands: 'outside', kind: 'do', text: 'swift build' }, { waitMs: 120 });
    expect(outside).toEqual({ ok: false, error: 'the daemon did not answer the outside run in time — is it running?' });
  });

  it('is not taken down by an answer it cannot write: that ask goes, and the next is answered', async () => {
    const dir = await tempDir();
    const heard: string[] = [];
    const watch = watchAsks(dir, (ask) => { heard.push(ask.text); return Promise.resolve('done'); });
    try {
      rmSync(answersOf(dir), { recursive: true });
      writeFileSync(answersOf(dir), 'no folder');
      writeFileSync(join(dir, 'browser-aaaaaa.json'), JSON.stringify({ kind: 'read', text: 'first' }));
      expect(await until(() => heard.length === 1 && !existsSync(join(dir, 'browser-aaaaaa.json')), WAIT_MS)).toBe(true);
      rmSync(answersOf(dir));
      mkdirSync(answersOf(dir));
      expect(await askThroughDir(dir, { hands: 'browser', kind: 'read', text: 'second' }, { waitMs: WAIT_MS })).toEqual(ok('done'));
      expect(heard).toEqual(['first', 'second']);
    } finally { watch.close(); }
  });

  it('leaves a worker’s folder alone while it, or its home, is a link: no ask there is read, no answer written there, and it answers on once the folder is its own', async () => {
    for (const linked of ['facts', 'home'] as const) {
      const at = workerFolders('asks');
      const heard: string[] = [];
      const watch = watchAsks(at.dir, (ask) => { heard.push(ask.text); return Promise.resolve(`done: ${ask.text}`); });
      const { left, other } = await stoodInPlace(linked, at, { name: 'browser-aaaaaa.json', text: JSON.stringify({ kind: 'read', text: 'other' }) });
      const answered = await askThroughDir(at.dir, { hands: 'browser', kind: 'read', text: 'own' }, { waitMs: WAIT_MS });
      watch.close();
      rmSync(at.home, { recursive: true });
      expect([linked, left, answered, heard, readdirSync(other)]).toEqual([linked, true, ok('done: own'), ['own'], ['browser-aaaaaa.json']]);
    }
  });

  it('accepts only this request’s handoff tag and explains a caller missing continuation support', async () => {
    const dir = await tempDir();
    const reply = { workerDrive: true, content: [{ type: 'text', text: 'answer the page request' }] } as const;
    let mismatched = true;
    const watch = watchAsks(dir, (ask) => Promise.resolve(JSON.stringify({ replyTo: mismatched ? 'another-request.json' : ask.replyTo, reply })));
    const handoff = vi.fn(() => Promise.resolve(ok('delivered to this worker')));
    const ask = { hands: 'browser', kind: 'do', text: 'inspect the page' } as const;
    try {
      expect(await askThroughDir(dir, ask, { handoff })).toEqual(ok(JSON.stringify({ replyTo: 'another-request.json', reply })));
      expect(handoff).toHaveBeenCalledTimes(0);
      mismatched = false;
      expect(await askThroughDir(dir, ask, { handoff })).toEqual(ok('delivered to this worker'));
      expect(handoff).toHaveBeenCalledExactlyOnceWith(reply);
      expect(await askThroughDir(dir, ask)).toEqual({ ok: false, error: 'this browser caller cannot receive a worker drive handoff; no further drive ran' });
      expect(handoff).toHaveBeenCalledTimes(1);
      expect(readdirSync(dir)).toEqual([]);
    } finally { watch.close(); }
  });

  it('keeps a normal drive handoff alive after its file and watcher are closed', async () => {
    const dir = await tempDir();
    const worker = workerDrive();
    const signals: AbortSignal[] = [];
    const drive = vi.fn(async (): ReturnType<Goals['do']> => {
      const answer = await worker.once('read this page', 1);
      return goalResultFixture(answer);
    });
    const access = browserAccessFixture({
      goals: () => goalMethodsFixture(drive),
      gate: () => ({ card: () => Promise.resolve(null), line: 'read this page' }), worker: () => worker,
    });
    const answer = (ask: BrowserAsk, signal: AbortSignal): Promise<string> => { signals.push(signal); return answerAsk(access, ask, signal); };
    const watch = watchAsks(dir, answer);
    try {
      expect(await askThroughDir(dir, { hands: 'browser', kind: 'do', text: 'read this page' }, { handoff: (reply) => {
        expect(reply.workerDrive).toBe(true);
        return Promise.resolve(ok('handed to the same worker'));
      } })).toEqual(ok('handed to the same worker'));
      expect(readdirSync(dir)).toEqual([]);
      watch.close();
      expect(signals[0]?.aborted).toBe(false);
      expect(worker.signal().aborted).toBe(false);
      const resumed = watchAsks(dir, answer);
      try {
        const result = await askThroughDir(dir, { hands: 'browser', kind: 'act', text: '{"action":"answer","decision":"1","text":"page read"}' });
        expect(result.ok && JSON.parse(result.value)).toEqual({ workerDrive: true, content: [{ type: 'text', text: 'page read' }] });
        expect(drive).toHaveBeenCalledTimes(1);
      } finally { resumed.close(); }
    } finally { watch.close(); worker.close('test finished'); }
  });

  it('does not let a removed request finish into a reused filename', async () => {
    const dir = await tempDir();
    const path = join(dir, 'browser-reused.json');
    const old = Promise.withResolvers<string>();
    const fresh = Promise.withResolvers<string>();
    const first = Promise.withResolvers<AbortSignal>();
    const second = Promise.withResolvers<AbortSignal>();
    const answer = vi.fn((ask: BrowserAsk, signal: AbortSignal) => {
      if (ask.text === 'old') { first.resolve(signal); return old.promise; }
      second.resolve(signal);
      return fresh.promise;
    });
    const watch = watchAsks(dir, answer);
    try {
      writeWhole(path, JSON.stringify({ hands: 'browser', kind: 'read', text: 'old' }));
      const oldSignal = await first.promise;
      rmSync(path);
      expect(await until(() => oldSignal.aborted, WAIT_MS)).toBe(true);
      writeWhole(path, JSON.stringify({ hands: 'browser', kind: 'read', text: 'fresh' }));
      const freshSignal = await second.promise;
      old.resolve('obsolete answer');
      fresh.resolve('fresh answer');
      const output = join(answersOf(dir), 'browser-reused.answer.json');
      expect(await until(() => existsSync(output), WAIT_MS)).toBe(true);
      expect(readFileSync(output, 'utf8')).toBe('fresh answer');
      expect(freshSignal.aborted).toBe(false);
      expect(answer).toHaveBeenCalledTimes(2);
    } finally { old.resolve('old stopped'); fresh.resolve('fresh stopped'); watch.close(); }
  });
});

describe('an ask a card holds up', () => {
  it.each(['request removal', 'watcher close'])('stops a pending click on %s while another request remains usable', async (how) => {
    const dir = await tempDir();
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#send': 'button "Send message"' } });
    const permission = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<string | null>();
    const finished = Promise.withResolvers<undefined>();
    const click = '{"action":"click","selector":"#send"}';
    const card = vi.fn((signal: AbortSignal | undefined) => {
      if (signal === undefined) throw new Error('permission has no request signal');
      permission.resolve(signal);
      return release.promise;
    });
    const access = browserAccessFixture({
      session: () => Promise.resolve(ok(session)),
      gate: (signal) => ({ card: () => card(signal), line: 'send' }),
    });
    const watch = watchAsks(dir, async (ask, signal) => {
      const said = await answerAsk(access, ask, signal);
      if (ask.text === click) finished.resolve(undefined);
      return said;
    }, 25);
    const stop = new AbortController();
    const pending = askThroughDir(dir, { hands: 'browser', kind: 'act', text: click }, { signal: stop.signal });
    try {
      const signal = await permission.promise;
      const independent = await askThroughDir(dir, { hands: 'browser', kind: 'act', text: '{"action":"text"}' });
      expect(independent).toEqual(ok(JSON.stringify({ content: [{ type: 'text', text: 'text' }] })));
      expect(signal.aborted).toBe(false);
      if (how === 'watcher close') watch.close();
      stop.abort();
      expect(await pending).toEqual({ ok: false, error: 'the browser ask was taken back before the daemon answered' });
      expect(await until(() => signal.aborted, WAIT_MS)).toBe(true);
      release.resolve(null); // Even a late approval cannot send the cancelled click.
      await finished.promise;
      if (how === 'request removal') {
        expect(await askThroughDir(dir, { hands: 'browser', kind: 'act', text: '{"action":"text"}' })).toEqual(independent);
      }
      expect(pressed).toEqual([]);
      expect(card).toHaveBeenCalledTimes(1);
      expect(readdirSync(dir)).toEqual([]);
    } finally { stop.abort(); release.resolve(null); watch.close(); }
  });

  /** A daemon whose answer, "found it", takes `ms`, touching the ask every 25 ms meanwhile. */
  const slowDaemon = async (ms: number): Promise<{ readonly dir: string; readonly watch: ReturnType<typeof watchAsks> }> => {
    const dir = await tempDir();
    return { dir, watch: watchAsks(dir, () => new Promise((resolve) => setTimeout(() => { resolve('found it'); }, ms)), 25) };
  };

  it('waits as long as the daemon still works on it, and no longer once it has stopped', async () => {
    // The answer takes three times the CLI's wait: a card on the way, waiting on you. The wait outlasts the daemon's
    // sweep, which finds the ask when fs.watch is late or loses it (100–200 ms on macOS) — a 100 ms wait timed out first.
    const wait = PTY.hookPollMs * 2;
    const { dir, watch } = await slowDaemon(wait * 3);
    expect(await askThroughDir(dir, { hands: 'browser', kind: 'do', text: 'open the list' }, { waitMs: wait })).toEqual(ok('found it'));
    watch.close();
  });

  it('says the daemon is still on it while it is, so a CLI does not read the silence as stuck', async () => {
    const { dir, watch } = await slowDaemon(600);
    const said: string[] = [];
    expect(await askThroughDir(dir, { hands: 'browser', kind: 'do', text: 'open the list' }, { said: (line) => said.push(line), sayEveryMs: 150 })).toEqual(ok('found it'));
    expect(said.length).toBeGreaterThanOrEqual(2);
    expect(new Set(said)).toEqual(new Set([STILL_ON_IT]));
    watch.close();
  });

  it('is taken back when the CLI stops it, and its answer is never written for nobody', async () => {
    const dir = await tempDir();
    let finish = (): void => undefined;
    const watch = watchAsks(dir, () => new Promise((resolve) => { finish = () => { resolve('too late'); }; }), 25);
    const stop = new AbortController();
    const asked = askThroughDir(dir, { hands: 'browser', kind: 'do', text: 'open the list' }, { signal: stop.signal });
    await until(() => readdirSync(dir).length === 1, WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 100));
    stop.abort();
    expect(await asked).toEqual({ ok: false, error: 'the browser ask was taken back before the daemon answered' });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(readdirSync(dir)).toEqual([]);
    watch.close();
  });
});

describe('answerAsk', () => {
  it('runs the ask on the task\'s goals in the tool\'s words, and says so when there are none', async () => {
    const calls: string[] = [];
    const access: BrowserAccess = {
      session: () => Promise.resolve(null),
      gate: () => null,
      device: () => null,
      goals: () => ({
        do: (goal, url) => { calls.push(`do ${goal} @ ${url ?? '-'}`); return Promise.resolve(ok({ done: true, line: 'done: x', findings: [{ check: 'x', ok: true }], cost: { usd: 0, turns: 1 }, thoughtMs: 1, ...NO_CLOCK, why: '' })); },
        check: (claim) => { calls.push(`check ${claim}`); return Promise.resolve(ok({ done: false, line: 'does not hold: y', findings: [{ check: claim, ok: false, why: 'no' }], cost: { usd: 0, turns: 1 }, thoughtMs: 1, ...NO_CLOCK, why: 'no' })); },
        read: (url) => { calls.push(`read ${url}`); return Promise.resolve(ok({ url, title: 'Docs', settled: true, lines: ['a', 'b'], from: 1, total: 2 })); },
      }),
    };
    expect(await answerAsk(access, { hands: 'browser', kind: 'do', text: 'x', url: 'http://a/' })).toBe('done: x\n- ok: x');
    expect(await answerAsk(access, { hands: 'browser', kind: 'check', text: 'y' })).toBe('does not hold: y\n- not ok: y — no');
    expect(await answerAsk(access, { hands: 'browser', kind: 'read', text: 'http://d/' })).toBe('Docs\na\nb');
    expect(calls).toEqual(['do x @ http://a/', 'check y', 'read http://d/']);
    expect(await answerAsk(undefined, { hands: 'browser', kind: 'do', text: 'x' })).toBe(NO_GOALS);
    expect(await answerAsk({ session: () => Promise.resolve(null), goals: () => null, device: () => null, gate: () => null }, { hands: 'browser', kind: 'read', text: 'http://d/' })).toBe(NO_GOALS);
  });

  it('relays the existing browser tool with zero supporting calls and its own irreversible-click gate', async () => {
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#submit': 'button "Submit application"' } });
    const card = vi.fn(() => Promise.resolve('parked because: outward'));
    const access = browserAccessFixture({ session: () => Promise.resolve(ok(session)), gate: () => ({ card, line: 'submit the application' }) });
    expect(JSON.parse(await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"text"}' }))).toEqual({ content: [{ type: 'text', text: 'text' }] });
    expect(JSON.parse(await answerAsk(access, { hands: 'browser', kind: 'act', text: '{"action":"click","selector":"#submit"}' }))).toEqual({ content: [{ type: 'text', text: 'click button "Submit application" at https://app.example — it changes the site and needs your decision: not done — parked because: outward' }], isError: true });
    expect(card).toHaveBeenCalledTimes(1);
    expect(pressed).toEqual([]);
  });

  it('refuses malformed, unsupported-device and taskless direct acts before opening a session', async () => {
    const session = vi.fn(() => Promise.resolve(null));
    const gate = { card: () => Promise.resolve(null), line: 'read the screen' };
    const access: BrowserAccess = { session, goals: () => null, device: () => null, gate: () => gate };
    const ask = { hands: 'browser', kind: 'act', text: '{"action":"fly"}' } as const;
    expect(JSON.parse(await answerAsk(access, ask))).toEqual({ isError: true, content: [{ type: 'text', text: 'browser act needs a browser-tool JSON object with action open, click, type, select, text, screenshot, console, network, answer, cancel or pending; no action ran' }] });
    expect(JSON.parse(await answerAsk(access, { ...ask, hands: 'device' }))).toEqual({ isError: true, content: [{ type: 'text', text: 'device act is not available: this tool only controls the task’s browser; no device action ran' }] });
    expect(JSON.parse(await answerAsk({ ...access, gate: () => null }, { ...ask, text: '{"action":"text"}' }))).toEqual({ isError: true, content: [{ type: 'text', text: 'browser act needs a task this worker holds; no browser action ran' }] });
    expect(session).toHaveBeenCalledTimes(0);
  });
});
