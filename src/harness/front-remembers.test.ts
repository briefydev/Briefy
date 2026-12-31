// **The front remembers across restarts** (task row 52, item 7). Every line typed to the front and every answer is in
// the transcript, and each daemon still opened its front blank: the conversation was gone at every restart. These boot
// a front twice on one store, as two daemons on one home do, and read what the second one's first turn was sent.
//
// **…and starts again where you say so** (task row 104): `/clear`, or the folder leaving the sidebar — on every reader
// at once: the front's thread, the replay a client reads, the recap the next daemon opens on. `^Z` after leaving puts it
// back. Nothing is deleted.
//
// **…and never before the folder was made** (task row 110): a folder made again under a gone folder's name.
import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { asStamped, stampedSchema } from '../core/events.js';
import { ok } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import { standUp, type Stood } from '../evals/daemon-fixture.js';
import { observed } from '../evals/kit.js';
import { openStore } from '../memory/store.js';
import { EMPTY_USAGE, type Provider } from '../providers/types.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { attachedTo } from './fixture.js';
import type { Booted } from './booted.js';
import { chatStart } from './chat-start.js';
import { handlersFor } from './handlers.js';
import { listeningModel, onlyModel } from './model-fixture.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';

/** Every message the model was sent, one a turn; and every thread opened and closed on it. */
const sent: string[] = [];
const threads = { opened: 0, closed: 0 };
/** While on, a thread opened then answers no turn until the turn is stopped: the turn `/clear` finds in flight. */
const hold = { on: false };
/** While on, a thread opened then keeps no thread of its own — an API key's path, or a local model's: the front sends
 *  it the window every turn, and `sizes` says how many messages each request carried. */
const windowed = { on: false };
const sizes: number[] = [];

/** A plan login's shape: it keeps its own thread, and answers a line by naming it. */
const listening = (): Provider => {
  threads.opened += 1;
  const heard = listeningModel(sent, (content) => `heard “${content.split('\n').at(-1) ?? ''}”`);
  const holding = hold.on;
  return {
    ...heard,
    keepsHistory: !windowed.on,
    async *stream(req, signal) {
      sizes.push(req.messages.length);
      if (!holding) {
        yield* heard.stream(req, signal);
        return;
      }
      await new Promise<void>((stopped) => {
        if (signal?.aborted === true) stopped();
        signal?.addEventListener('abort', () => { stopped(); }, { once: true });
      });
      // What a vendor's stream says when it is stopped.
      yield { type: 'error', message: 'The operation was aborted.' };
    },
    close: () => {
      threads.closed += 1;
      return heard.close();
    },
  };
};

/** The one model this machine has: the front every daemon here opens on. */
const MODEL = 'plan-a:model-a';
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(MODEL, listening) }));

/** A repo of its own and a store file for it: where each case's daemons stand, one after another. */
const onStore = async (): Promise<readonly [string, string]> => [await tempRepo(), join(await tempDir(), 'store.sqlite')];

/** The chat on the one model, as `/use` takes it: a chat is chosen at its first turn, never at boot. */
const onModel = async (b: Booted): Promise<Booted> => {
  if (b.front.candidate !== MODEL) await b.front.select(MODEL);
  return b;
};

/** One daemon's attachment of `cwd`, on the store at `db`, its chat on the one model. */
const daemon = async (cwd: string, db: string): Promise<Booted> => onModel(await mustBoot({ cwd, db, auth: NO_AUTH, workers: 'none', preferred: MODEL }));

/** What the next daemon's front sends on its first two turns. */
const nextDaemonSends = async (cwd: string, db: string): Promise<readonly string[]> => {
  const next = await daemon(cwd, db);
  sent.length = 0;
  await next.front.run('where were we?');
  await next.front.run('go on');
  await next.stop();
  return [...sent];
};

const HEAD = /^This conversation was restarted/u;

describe('the front, booted on a store where an earlier daemon talked', () => {
  it('opens its first turn with the newest turns it had there — and with nothing where there were none', async () => {
    const [cwd, db] = await onStore();
    const first = await daemon(cwd, db);
    sent.length = 0;
    await first.front.run('how do I run the parser?');
    await first.front.run('/help');
    await first.front.wake('event: task #3 is done');
    await first.front.run('and the tests?');
    await first.stop();
    // A store with nothing in it: the first turn is the line and its state, nothing carried.
    expect(sent[0]).not.toMatch(HEAD);
    const [opening = '', after = ''] = await nextDaemonSends(cwd, db);
    expect(opening).toMatch(HEAD);
    expect(opening).toContain('- asked: how do I run the parser?\n  you said: heard “how do I run the parser?”');
    expect(opening).toContain('- asked: and the tests?\n  you said: heard “and the tests?”');
    // A command and the daemon's news were never in the thread, so they are not carried into it.
    expect(opening).not.toContain('/help');
    expect(opening).not.toContain('task #3');
    expect(opening.endsWith('where were we?')).toBe(true);
    // …once: the thread holds it from there, and the next turn is its state and its line.
    expect(after).not.toMatch(HEAD);
  });

  it('carries turns that were answered or failed, read in order: ids start again at every boot, and a daemon can die mid-turn', async () => {
    const [cwd, db] = await onStore();
    const folder = repoKey(cwd);
    const started = (turnId: string, kind: string, input: string): Record<string, unknown> => ({ type: 'turn.started', turnId, kind, input });
    const words = (turnId: string, text: string): Record<string, unknown> => ({ type: 'turn.delta', turnId, text });
    const done = (turnId: string): Record<string, unknown> => ({ type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 });
    const rows: readonly (readonly [string, Record<string, unknown>])[] = [
      [folder, started('t1', 'chat', 'how do I run the parser?')], [folder, words('t1', 'with npm run parse')], [folder, done('t1')],
      [folder, started('t2', 'event', 'event: task #3 is done')], [folder, words('t2', '→ merge 3')], [folder, done('t2')],
      [folder, started('t3', 'command', '/status')], [folder, words('t3', 'one task running')], [folder, done('t3')],
      [folder, started('t4', 'chat', 'make it faster')], [folder, { type: 'turn.error', turnId: 't4', message: 'rate limited' }],
      // The daemon died here, mid-answer: a start with no end.
      [folder, started('t5', 'chat', 'and the docs?')], [folder, words('t5', 'the docs sa')],
      // The next daemon's turns are t1 again.
      [folder, started('t1', 'chat', 'what about tests?')], [folder, words('t1', 'run ')], [folder, words('t1', 'npm test')], [folder, done('t1')],
      // Another folder on the same store: its own conversation, never this one's.
      ['/elsewhere', started('t1', 'chat', 'the other folder’s line')], ['/elsewhere', words('t1', 'its answer')], ['/elsewhere', done('t1')],
    ];
    const store = openStore(db);
    if (!store.ok) throw store.error;
    rows.forEach(([repo, e], i) => store.value.appendEvent(asStamped(e, { seq: i + 1, at: Date.now(), repo })));
    store.value.close();
    const [opening = ''] = await nextDaemonSends(cwd, db);
    expect(opening).toContain('- asked: how do I run the parser?\n  you said: with npm run parse\n- asked: make it faster\n  you said: (this turn failed: rate limited)\n- asked: what about tests?\n  you said: run npm test\n');
    for (const gone of ['and the docs?', 'task #3', '/status', 'other folder']) expect(opening).not.toContain(gone);
  });
});

/** The lines a client opening here replays: what was typed, in order, from where the conversation starts. */
const replayed = async (b: Booted): Promise<readonly string[]> => {
  const tail = await handlersFor(b).handlers.get('transcript.tail')?.({ limit: 400 });
  const read = z.array(stampedSchema).safeParse(tail?.ok === true ? tail.value : []);
  return (read.success ? read.data : []).flatMap((e) => (e.type === 'turn.started' ? [e.input] : []));
};

describe('a folder made again under a gone folder’s name', () => {
  // A new `V_Test` must not open on the chat a deleted `V_test` had — a gone folder's rows match its name case-blind,
  // and a folder deleted on disk leaves no mark that ends its chat.
  it('opens on an empty chat: what was said before the folder was made is neither replayed nor carried', async () => {
    const [cwd, db] = await onStore();
    const gone = repoKey(cwd).toUpperCase();
    const before = statSync(cwd).birthtimeMs - 18 * 24 * 3_600_000;
    const turn = (turnId: string, input: string): readonly Record<string, unknown>[] => [
      { type: 'turn.started', turnId, kind: 'chat', input },
      { type: 'turn.delta', turnId, text: 'board #6 failed' },
      { type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 },
    ];
    const store = openStore(db);
    if (!store.ok) throw store.error;
    [...turn('t1', 'Hi'), ...turn('t2', 'lk')].forEach((e, i) => store.value.appendEvent(asStamped(e, { seq: i + 1, at: before, repo: gone })));
    store.value.close();
    const b = await daemon(cwd, db);
    expect(await replayed(b)).toEqual([]);
    sent.length = 0;
    await b.front.run('hello');
    expect(sent[0]).not.toMatch(HEAD);
    expect(await replayed(b)).toEqual(['hello']);
    await b.stop();
  });
});

/** A daemon whose chat said `line` and was then cleared; with `holding`, its new thread answers no turn until it is stopped. */
const clearedAfter = async (line: string, o: { readonly holding?: boolean } = {}): Promise<Booted> => {
  const [cwd, db] = await onStore();
  const b = await daemon(cwd, db);
  await b.front.run(line);
  hold.on = o.holding === true;
  await b.front.clear();
  hold.on = false;
  return b;
};
/** A turn begun on a holding thread: what the bus says from here on, the turn, and its id. */
const inFlight = async (b: Booted) => {
  const { seen } = observed(b);
  const long = b.front.run('think about it for a long while');
  await vi.waitFor(() => {
    expect(seen.some((e) => e.type === 'turn.started')).toBe(true);
  });
  return { seen, long, turnId: seen.find((e) => e.type === 'turn.started')?.turnId };
};

describe('/clear', () => {
  it('opens a new thread with nothing carried, and the replay and the next daemon read from the mark', async () => {
    const [cwd, db] = await onStore();
    const first = await daemon(cwd, db);
    await first.front.run('how do I run the parser?');
    const before = { ...threads };
    await first.front.clear();
    expect(threads).toEqual({ opened: before.opened + 1, closed: before.closed + 1 });
    sent.length = 0;
    await first.front.run('what changed?');
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(HEAD);
    expect(await replayed(first)).toEqual(['what changed?']);
    await first.stop();
    const [opening = ''] = await nextDaemonSends(cwd, db);
    expect(opening).toMatch(HEAD);
    expect(opening).toContain('- asked: what changed?');
    expect(opening).not.toContain('parser');
  });

  // A path that keeps no thread is sent its window every turn (`front-session.ts window`): after `/clear` the window is
  // the new line alone, so the old turns reach the model on no path.
  it('sends a path that keeps no thread of its own only the new line after it', async () => {
    const [cwd, db] = await onStore();
    windowed.on = true;
    const b = await daemon(cwd, db);
    await b.front.run('how do I run the parser?');
    sizes.length = 0;
    await b.front.run('and the tests?');
    await b.front.clear();
    await b.front.run('what changed?');
    windowed.on = false;
    await b.stop();
    expect(sizes).toEqual([3, 1]);
  });

  it('stops the turn in flight first: its last word lands before the mark, and the next line is the new conversation', async () => {
    const [cwd, db] = await onStore();
    hold.on = true;
    const b = await daemon(cwd, db);
    hold.on = false;
    const { seen, long, turnId } = await inFlight(b);
    await b.front.clear();
    await long;
    // Stopped as moved, never drawn as a failure: the room, the phone and Telegram read `moved` (the review of row 104).
    expect(seen.find((e) => e.type === 'turn.error' && e.turnId === turnId)).toMatchObject({ message: 'a new conversation', moved: true });
    const mark = seen.findIndex((e) => e.type === 'chat.cleared');
    expect(mark).toBeGreaterThan(0);
    expect(seen.slice(mark).filter((e) => 'turnId' in e && e.turnId === turnId)).toEqual([]);
    await b.front.run('and now?');
    expect(await replayed(b)).toEqual(['and now?']);
    await b.stop();
  });
});

/** A daemon call in `b`'s folder, and the rows `chat.list` answers. */
const chatCall = async (b: Booted, method: string, params: unknown) => handlersFor(b).handlers.get(method)?.(params);
const listedRows = z.object({ rows: z.array(z.object({ id: z.number(), first: z.string(), open: z.boolean() })), older: z.number() });

describe('another chat gone back to', () => {

  it('goes on in that chat, opened once on its own turns and none of the chat left', async () => {
    const b = await clearedAfter('how do I run the parser?');
    await b.front.run('what changed?');
    const listed = await chatCall(b, 'chat.list', {}), { rows, older } = listedRows.parse(listed?.ok === true ? listed.value : null);
    expect([rows.map((r) => [r.first, r.open]).toSorted(), older, rows.find((r) => !r.open)?.id]).toEqual([[['how do I run the parser?', false], ['what changed?', true]], 0, 0]);
    const before = { ...threads };
    expect(await chatCall(b, 'chat.open', { id: 0 })).toEqual(ok('Back in “how do I run the parser?”.'));
    // Its own mark came back to it on the bus, and opened no second thread.
    await b.front.idle();
    expect(threads).toEqual({ opened: before.opened + 1, closed: before.closed + 1 });
    expect(await replayed(b)).toEqual(['how do I run the parser?']);
    sent.length = 0;
    await b.front.run('go on');
    expect(sent[0]).toMatch(HEAD);
    expect(sent[0]).toContain('- asked: how do I run the parser?');
    expect(sent[0]).not.toContain('what changed?');
    expect(await replayed(b)).toEqual(['how do I run the parser?', 'go on']);
    await b.stop();
  });

  it('stops the answer in flight with its words before the mark, and the line sent while it ran goes to that chat next, said', async () => {
    const b = await clearedAfter('how do I run the parser?', { holding: true });
    const { seen, long, turnId } = await inFlight(b);
    const waiting = b.front.run('and this');
    await vi.waitFor(() => {
      expect(b.front.waiting()).toHaveLength(1);
    });
    expect(await chatCall(b, 'chat.open', { id: 0 })).toEqual(ok('Back in “how do I run the parser?”. The answer that was running stopped; what it said stays in the chat you left. The line you sent while it ran goes to this chat next.'));
    await Promise.all([long, waiting]);
    expect(seen.find((e) => e.type === 'turn.error' && e.turnId === turnId)).toMatchObject({ message: 'another chat gone back to', moved: true });
    const mark = seen.findIndex((e) => e.type === 'chat.restored');
    expect(seen.slice(mark).filter((e) => 'turnId' in e && e.turnId === turnId)).toEqual([]);
    expect(await replayed(b)).toEqual(['how do I run the parser?', 'and this']);
    await b.stop();
  });
});

/** A daemon standing in one repo and a second repo it knows, which has a conversation of its own. */
const withOther = async (run: (here: Booted, other: Booted, stood: Stood) => Promise<void>): Promise<void> => {
  const stood = await standUp(await tempRepo(), { preferred: MODEL });
  try {
    const first = stood.repos.all()[0];
    if (first === undefined) throw new Error('no first attachment');
    const here = await onModel(first);
    const other = await onModel(await attachedTo(stood, await tempRepo()));
    await other.front.run('hello from the other folder');
    await run(here, other, stood);
  } finally {
    await stood.close();
  }
};

/** `^Z` in `b`, and what it said it did. */
const undo = async (b: Booted): Promise<unknown> => handlersFor(b).handlers.get('undo')?.({});

describe('a folder that leaves the sidebar', () => {
  it('starts its chat again where nobody stands in it, and ^Z puts it back', () =>
    withOther(async (here, other, stood) => {
      const name = basename(other.repo);
      await stood.repos.release(other.folder);
      await here.front.run(`/repo archive ${name}`);
      expect(chatStart(stood.shared.store, other.folder)).toBeGreaterThan(0);
      const opened = await attachedTo(stood, other.folder);
      expect(await replayed(opened)).toEqual([]);
      expect(await undo(here)).toEqual(ok(`undone: put ${name} back in the sidebar, with its chat`));
      expect(await replayed(opened)).toEqual(['hello from the other folder']);
      // A second ^Z finds the leave spent — the row came back — and a /clear made since stands (the review of row 104).
      await opened.front.clear();
      expect(await undo(here)).toEqual(ok('nothing to undo'));
      expect(await replayed(opened)).toEqual([]);
    }));

  // The review of row 104: a leave's clear still queued on the folder's lane when ^Z landed marked over the restore and
  // emptied the room again. The reread says the restore again when the start moved since: ^Z's word is the last.
  it('says the restore again when a clear marked over it before the conversation was read back', async () => {
    const b = await clearedAfter('what changed?');
    expect(await replayed(b)).toEqual([]);
    await b.front.reread(0);
    expect(await replayed(b)).toEqual(['what changed?']);
    await b.stop();
  });

  // Where the folder is attached, the front's own mark comes back to it on the bus (`repos.ts`).
  it('ends in the last chat asked for, one thread each, where two are asked for without waiting', () =>
    withOther(async (here) => {
      for (const line of ['how do I run the parser?', 'what changed?']) { await here.front.run(line); await here.front.clear(); }
      await here.front.run('a third chat');
      const listed = await chatCall(here, 'chat.list', {}), { rows } = listedRows.parse(listed?.ok === true ? listed.value : null);
      const changed = rows.find((r) => r.first === 'what changed?')?.id ?? -1, before = { ...threads };
      await Promise.all([chatCall(here, 'chat.open', { id: 0 }), chatCall(here, 'chat.open', { id: changed })]);
      await here.front.idle();
      expect(threads).toEqual({ opened: before.opened + 2, closed: before.closed + 2 });
      expect(await replayed(here)).toEqual(['what changed?']);
    }));

  it('ends in a new chat where a clear is asked for after another chat, without waiting', () =>
    withOther(async (here) => {
      await here.front.run('how do I run the parser?');
      await here.front.clear();
      await here.front.run('what changed?');
      await Promise.all([chatCall(here, 'chat.open', { id: 0 }), here.front.clear()]);
      await here.front.idle();
      expect(await replayed(here)).toEqual([]);
      sent.length = 0;
      await here.front.run('fresh');
      expect(sent[0]).not.toMatch(HEAD);
    }));

  it('gives the front standing in it a new thread, and ^Z reads the conversation back into one', () =>
    withOther(async (here, other) => {
      await here.front.run(`/repo archive ${basename(other.repo)}`);
      await vi.waitFor(async () => {
        expect(await replayed(other)).toEqual([]);
      });
      await undo(here);
      await vi.waitFor(async () => {
        expect(await replayed(other)).toEqual(['hello from the other folder']);
      });
      await other.front.idle();
      sent.length = 0;
      await other.front.run('go on');
      expect(sent[0]).toMatch(HEAD);
      expect(sent[0]).toContain('- asked: hello from the other folder');
    }));
});
