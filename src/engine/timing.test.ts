// The client's timing regressions (S17, the owner's 2026-10-16 targets), held in frames and reads, never milliseconds
// (AGENTS.md "Tests and evals", rule 3; speed itself is proven only in the scale eval): a switch to a pane already
// cached shows in the first frame after the click, the switched folder's own state fetched and shown in the first
// frame too, on a bounded number of calls, and a daemon that came back the same from the socket opening again. Each
// count closes on the write of the first frame that **shows** the state (`paintedAt`), never on the first frame after
// the input — which is what the stall watch times, and which a frame of the old state would satisfy. The idle clock's
// tick (S167, #496) is held in plans counted, in `session.test.ts`.
import { describe, expect, it } from 'vitest';
import { click, findText, mount, paintedAt, settle, type Mounted, type Stand } from './drive-fixture.js';
import { BACK } from './reconnect.js';
import { fakeClient, type FakeClient } from '../evals/frame-fixture.js';
import { CLIENT } from '../core/budgets.js';
import { ok } from '../core/result.js';
import type { Stamped } from '../core/events.js';
import { GONE } from '../ui/status.js';
import { attachParams } from '../core/rpc.js';

const REPOS = [
  { repo: '/r/a', name: 'alpha', attached: true, tasks: 0, counts: {}, branch: 'main' },
  { repo: '/r/b', name: 'bravo', attached: false, tasks: 0, counts: {}, branch: 'main' },
];
const SWITCHES = 6;
/** Long past any target, so a frame that never comes fails as missing rather than as slow. */
const GIVE_UP_MS = 3_000;
/** The daemon answers from memory, so nothing the client awaits outlasts a frame: the first frame written after the
 *  input shows the state, and a second is a frame of a state half landed. */
const FIRST_FRAME = 1;
/** The calls a switch asks the daemon for, cached or not, and a client that came back asks its new socket, before the
 *  frame that shows the state: 12 and 11, measured 2026-10-20. Each is a round trip a real daemon makes the person
 *  wait on, so one more fails here. A client that came back says its hello first since scale step 6b (+1): this fake
 *  daemon offers no resume, so the room is read whole after it; a daemon that resumes is asked five calls in all
 *  (`reconnect.test.ts` "a reconnect that resumes"). */
const SWITCH_CALLS = 12;
const BACK_CALLS = 12;

/** One line the daemon replays into a folder's conversation, new on every attach: what proves a frame shows the
 *  state fetched for **this** visit, not the pane kept from the last one. */
const visitLine = (folder: string, visit: number): string => `${folder} visit ${String(visit)}`;
/** Numbered after every event of the visits before, as a daemon's bus numbers them: a kept pane has read those, and a
 *  replay under a number it has read is one it rightly drops as already drawn. */
const replayed = (folder: string, visit: number): readonly Stamped[] => {
  const text = visitLine(folder, visit);
  const turn = { turnId: text, repo: folder, at: 1 };
  const seq = visit * 3;
  return [
    { type: 'turn.started', kind: 'chat', input: 'where am I', seq: seq + 1, ...turn },
    { type: 'turn.delta', text, seq: seq + 2, ...turn },
    { type: 'turn.done', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: seq + 3, ...turn },
  ];
};

type Daemon = {
  readonly answer: (method: string, params?: unknown) => unknown;
  /** The line of the attach the daemon answered last. */
  readonly line: () => string;
  /** The day's money as that attach's `status` says it, new on every one, as the bar shows it. */
  readonly money: () => string;
  /** Holds every `repo.attach` until the returned release: nothing fresh can land, so a frame is the client's own. */
  readonly hold: () => () => void;
};

/** A daemon over two folders that knows which one this client attached to last, and how many times it has. */
const daemon = (): Daemon => {
  let here = '/r/a';
  let visit = 0;
  let held: Promise<void> | undefined;
  const attach = (params: unknown): unknown => {
    here = attachParams.parse(params).cwd;
    visit += 1;
    return { repo: here, folder: here, candidate: 'fake:model', adapters: [] };
  };
  return {
    line: () => visitLine(here, visit),
    money: () => `24h $${String(visit)}.00/$20`,
    hold: () => {
      let release = (): void => undefined;
      held = new Promise((r) => { release = r; });
      return () => {
        held = undefined;
        release();
      };
    },
    answer: (method, params) => {
      if (method === 'repo.attach') return held === undefined ? attach(params) : held.then(() => attach(params));
      if (method === 'repos.list') return REPOS;
      if (method === 'transcript.tail') return replayed(here, visit);
      // Every read the room is built from answers: one that did not keeps the room on screen (S17), and the
      // refresh being timed would never land.
      if (method === 'status') return { candidate: 'fake:model', prefixHash: '', busy: false, pending: [], day: { spentUsd: visit, ceilingUsd: 20 } };
      if (method === 'board.list') return [];
      if (method === 'profile.get') return 'auto-edits';
      return null;
    },
  };
};

const titled = (folder: string) => (rows: readonly string[]): boolean => rows.some((r) => r.includes(`┌ ${folder.slice(-1)} `));
const has = (text: string) => (rows: readonly string[]): boolean => rows.some((r) => r.includes(text));

/** What one timed visit waits for: the frame that shows it, and what to let go of once it is painted. */
type Visit = { readonly shows: (rows: readonly string[]) => boolean; readonly release: () => void };
/** `kept`: the line the folder's pane showed when it was last left, if it showed one. */
type Timed = (d: Daemon, folder: string, kept: string | undefined) => Visit;

/** The visit line a folder's pane shows now, if any: read before a click leaves it, so what it kept is known. */
const shownIn = (m: Mounted, folder: string): string | undefined => {
  const line = new RegExp(`${folder} visit \\d+`);
  for (const row of m.frame()) {
    const hit = line.exec(row);
    if (hit !== null) return hit[0];
  }
  return undefined;
};

/** What one click cost until it showed: the frames written, and the calls the daemon was asked. */
type Cost = { readonly frames: number; readonly calls: number };

/** A click on a sidebar row, counted to the first frame `shows` passes: found before the count starts, painted by the
 *  loop on its own clock. */
const countedClick = async (m: Mounted, row: string, visit: Visit): Promise<Cost> => {
  const at = findText(m, row);
  const seen = paintedAt(m, visit.shows, GIVE_UP_MS);
  const frames = m.term.written.length;
  const calls = m.fake.asked.length;
  click(m, at.col, at.row, { unflushed: true });
  try {
    return { frames: (await seen) - frames, calls: m.fake.asked.length - calls };
  } finally {
    visit.release();
    await settle();
  }
};

/** Back and forth between the two folders, after one visit to each so both panes are cached. */
const switches = async (m: Mounted, d: Daemon, timed: Timed): Promise<readonly Cost[]> => {
  const kept = new Map<string, string>();
  let here = '/r/a';
  const leave = (): void => {
    const line = shownIn(m, here);
    if (line === undefined) kept.delete(here);
    else kept.set(here, line);
  };
  for (const [row, folder] of [['bravo', '/r/b'], ['alpha', '/r/a']] as const) {
    leave();
    const at = findText(m, row);
    click(m, at.col, at.row);
    here = folder;
    await settle();
  }
  const samples: Cost[] = [];
  for (let i = 0; i < SWITCHES; i += 1) {
    const [row, folder] = i % 2 === 0 ? ['bravo', '/r/b'] : ['alpha', '/r/a'];
    leave();
    samples.push(await countedClick(m, row, timed(d, folder, kept.get(folder))));
    here = folder;
    expect(d.line()).toContain(folder);
  }
  return samples;
};

/** A client on the two-folder daemon, settled, handed to `run`, and quit however `run` ends. */
const mounted = async (d: Daemon, run: (m: Mounted) => Promise<void>, again?: Stand['again']): Promise<void> => {
  const m = mount({ repo: '/r/a', repos: REPOS, answer: d.answer, tail: replayed('/r/a', 0), ...(again === undefined ? {} : { again }) });
  try {
    await settle();
    await run(m);
  } finally {
    m.app.quit();
  }
};

describe('a switch between folders', () => {
  // The cached paint is counted with every attach held, so nothing fetched can land inside it: what the frame has to
  // show is the line the folder's pane showed when it was left, which only a pane kept from then still holds — a cold
  // or empty pane, titled the same, never does.
  const cached: Timed = (d, folder, kept) => {
    if (kept === undefined) throw new Error(`${folder} showed no visit line when it was left, so nothing proves its pane was kept`);
    return { shows: (rows) => titled(folder)(rows) && has(kept)(rows), release: d.hold() };
  };
  // The visit after the click is the one a refreshed frame has to show: the line the daemon replays for that attach.
  const refreshed: Timed = (d, folder) => ({ shows: (rows) => titled(folder)(rows) && d.line().startsWith(folder) && has(d.line())(rows) && has(d.money())(rows), release: () => undefined });
  it.each([
    { what: 'cached switch paint', timed: cached },
    { what: 'complete refresh', timed: refreshed },
  ])(`$what: shown in the first frame after the click, on at most ${String(SWITCH_CALLS)} calls`, async ({ timed }) => {
    const d = daemon();
    await mounted(d, async (m) => {
      const costs = await switches(m, d, timed);
      expect(Math.max(...costs.map((c) => c.frames))).toBe(FIRST_FRAME);
      expect(Math.max(...costs.map((c) => c.calls))).toBeLessThanOrEqual(SWITCH_CALLS);
    });
  });
});

describe('a daemon that went away and came back', () => {
  const RECONNECTS = 2;
  it(`is painted back, with its own state, in the first frame after the socket opens again, on at most ${String(BACK_CALLS)} calls`, async () => {
    const d = daemon();
    /** The frames written when the socket opened again: what the count of frames to the one that shows it starts at. */
    let opened = 0;
    let written: readonly string[] = [];
    const sockets: FakeClient[] = [];
    const again: Stand['again'] = () => {
      opened = written.length;
      const next = fakeClient(d.answer);
      sockets.push(next);
      return Promise.resolve(ok(next.client));
    };
    await mounted(d, async (m) => {
      written = m.term.written;
      const costs: Cost[] = [];
      for (let i = 0; i < RECONNECTS; i += 1) {
        // Not gone any more, and the line of the attach the daemon that came back answered: never the frame before.
        const back = paintedAt(m, (rows) => !has(GONE)(rows) && has(BACK)(rows) && titled('/r/a')(rows) && has(d.line())(rows) && has(d.money())(rows), CLIENT.reconnectMs + GIVE_UP_MS);
        (sockets.at(-1) ?? m.fake).die();
        m.app.flush();
        expect(m.app.frame().join('\n')).toContain(GONE);
        costs.push({ frames: (await back) - opened, calls: sockets.at(-1)?.asked.length ?? 0 });
        await settle();
      }
      expect(costs.map((c) => c.frames)).toEqual([FIRST_FRAME, FIRST_FRAME]);
      expect(Math.max(...costs.map((c) => c.calls))).toBeLessThanOrEqual(BACK_CALLS);
    }, again);
  });
});
