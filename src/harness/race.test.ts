import { fakeDone } from './completion-fixture.js';
// Best of N, chosen by evidence (`race.ts`): one attempt per worker model, each pinned; the best settled one goes out,
// and each other one is told why it lost.
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import type { KeptFile, Stamped } from '../core/events.js';
import { bootHarness, noTasks, recordedHarness } from './fixture.js';
import type { Profile } from './modes.js';
import { NO_CLIENT, WITHDRAWN } from './ask.js';
import { createRaces, startRace } from './race.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { TerminalEnvironment } from '../workers/terminal-env.js';
import { deckKept } from './task-fixture.js';
import type { AdapterId } from '../workers/adapter.js';

/** A race asked for on a fresh harness, its card answered `answer`: what it pinned and started, each card, and its word. */
const racing = async (h: ReturnType<typeof bootHarness>, adapters: readonly AdapterId[], answer = 'race'): Promise<{ readonly pins: string[]; readonly started: string[]; readonly cards: readonly (readonly [string, readonly string[]])[]; readonly said: Awaited<ReturnType<typeof startRace>> }> => {
  const pins: string[] = [];
  const started: string[] = [];
  const cards: (readonly [string, readonly string[]])[] = [];
  const tasks = { ...noTasks, adapters: () => adapters, pin: (id: string, a: string) => { pins.push(`${id}:${a}`); return ok(''); }, start: (id: string) => { started.push(id); } };
  const ask = (text: string, options: readonly string[]): Promise<string> => { cards.push([text, options]); return Promise.resolve(answer); };
  return { pins, started, cards, said: await startRace({ store: h.store, bus: h.bus, tasks, ask }, 'add a dark mode toggle') };
};

it('says of every attempt that it was filed as the person, from their terminal, where it was started on a turn of theirs', async () => {
  const h = bootHarness(), tasks = { ...noTasks, adapters: (): readonly AdapterId[] => ['codex', 'raw-openai'], pin: () => ok(''), start: () => undefined };
  const own = ownWorkIn(() => h.store, () => undefined), terminal = TerminalEnvironment.from({ TYPED_IN: 'a terminal' });
  await startRace({ store: h.store, bus: h.bus, tasks, asPerson: own.asPersonIn(terminal), ask: () => Promise.resolve('race') }, 'add a dark mode toggle');
  const rows = h.store.tasks();
  expect(rows.ok && rows.value.map((r) => r.origin)).toEqual([{ kind: 'race', ref: 'r1', facts: { attempts: 2, by: 'codex', ranAsPerson: true } }, { kind: 'race', ref: 'r1', facts: { attempts: 2, by: 'raw-openai', ranAsPerson: true } }]);
  expect(rows.ok && rows.value.map((r) => own.terminalOf([r.id])?.variables())).toEqual([{ TYPED_IN: 'a terminal' }, { TYPED_IN: 'a terminal' }]);
});

it('says nothing of the person with a race started on no turn of theirs', async () => {
  const h = bootHarness();
  await racing(h, ['codex', 'raw-openai']);
  const rows = h.store.tasks();
  expect(rows.ok && rows.value.map((r) => r.origin?.facts)).toEqual([{ attempts: 2, by: 'codex' }, { attempts: 2, by: 'raw-openai' }]);
});

const lastWord = (seen: readonly Stamped[], id: string): string => seen.filter((e): e is Extract<Stamped, { type: 'task.alert' }> => e.type === 'task.alert' && e.taskId === id).at(-1)?.detail ?? '';

const reviewed = (h: ReturnType<typeof bootHarness>, id: string, blocking: number): void => {
  h.bus.emit({ type: 'task.reviewed', taskId: id, reviewTaskId: '', adapter: 'x', blockers: blocking, blocking, fixTaskId: '', findings: [] });
};

/** Two attempts racing on a fresh harness, and a merge that notes what it merged. */
const twoRacing = async () => {
  const h = recordedHarness();
  await racing(h, ['codex', 'raw-openai']);
  const merged: string[] = [];
  return { h, merged, merge: (id: string) => { merged.push(id); return Promise.resolve(ok('opened')); } };
};

/** One Briefy's coordinator: started, `play` heard, and stopped once what that settled is done. */
const oneBriefy = async (d: Parameters<typeof createRaces>[0], play: () => void = () => undefined): Promise<void> => {
  const races = createRaces(d);
  play();
  await new Promise((r) => setTimeout(r, 0));
  races.stop();
};

/** A race of two with the coordinator on, played by `play`: what it merged, and the harness. */
const raced = async (play: (h: ReturnType<typeof bootHarness>) => void, passed?: Readonly<Record<string, number>>): Promise<{ readonly h: ReturnType<typeof bootHarness>; readonly merged: readonly string[] }> => {
  const { h, merged, merge } = await twoRacing();
  const cross = passed === undefined ? {} : { cross: () => Promise.resolve(new Map(Object.entries(passed))) };
  await oneBriefy({ store: h.store, bus: h.bus, merge, ...cross }, () => { play(h); });
  return { h, merged };
};

describe('a race', () => {
  it('files the work once per worker model, each pinned to its own', async () => {
    const h = bootHarness();
    const r = await racing(h, ['codex', 'raw-openai']);
    expect(r.said.ok && r.said.value).toBe('race r1: #1 on codex · #2 on raw-openai — the best by evidence goes out, the rest are told why they lost; where each makes a result to look at, you pick');
    expect([r.pins, r.started]).toEqual([['1:codex', '2:raw-openai'], ['1', '2']]);
    // One worker model signed in races two tries on it; none has nothing to race.
    const alone = await racing(bootHarness(), ['codex']);
    expect([alone.said.ok && alone.said.value.startsWith('race r1: #1 on codex · #2 on codex — '), alone.pins]).toEqual([true, ['1:codex', '2:codex']]);
    const none = await racing(bootHarness(), []);
    expect([none.said, none.cards]).toEqual([{ ok: false, error: 'a race needs a worker model signed in — this machine has none' }, []]);
  });

  // A race spends once per attempt: one card names the work and each model first, and anything but its yes files nothing.
  it('asks on one card that names the work and the models, and files nothing on any other answer', async () => {
    const yes = await racing(bootHarness(), ['codex', 'raw-openai']);
    expect(yes.cards).toEqual([['Run “add a dark mode toggle” as 2 attempts at once, on codex and raw-openai? Each attempt spends its model’s usage, and the best by evidence goes out.', ['race', 'cancel']]]);
    expect((await racing(bootHarness(), ['codex'])).cards.map(([text]) => text)).toEqual(['Run “add a dark mode toggle” as 2 attempts at once, on codex? Each attempt spends its model’s usage, and the best by evidence goes out.']);
    for (const answer of ['cancel', NO_CLIENT, WITHDRAWN, '']) {
      const h = bootHarness();
      const no = await racing(h, ['codex', 'raw-openai'], answer);
      expect([no.said, no.pins, no.started, h.store.tasks()], answer).toEqual([{ ok: false, error: 'no race was started' }, [], [], ok([])]);
    }
  });

  it('ships the attempt with the fewest must-fix once all have settled, and tells the other why it lost', async () => {
    const { h, merged } = await raced((h) => {
      expect(fakeDone(h.store, '1', { costUsd: 0.2 }).ok).toBe(true);
      expect(fakeDone(h.store, '2', { costUsd: 0.5 }).ok).toBe(true);
      reviewed(h, '1', 2);
      reviewed(h, '2', 0);
    });
    expect(merged).toEqual(['2']);
    expect(lastWord(h.seen, '1')).toContain('race r1: lost to #2 — 2 must-fix left');
    expect(lastWord(h.seen, '2')).toContain('race r1: won — 0 must-fix left');
  });

  it('ranks an attempt its reviewer could not read below one that was read, and never as 0 must-fix', async () => {
    const { h, merged } = await raced((h) => {
      for (const id of ['1', '2']) expect(fakeDone(h.store, id, { costUsd: 0.2 }).ok).toBe(true);
      h.store.updateTask('1', { review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
      reviewed(h, '1', 0);
      reviewed(h, '2', 1);
    });
    expect([merged, lastWord(h.seen, '1').split(' · ')[0]]).toEqual([['2'], 'race r1: lost to #2 — not reviewed']);
  });

  // Task row 32, lever 7: running beats reading — the attempts' tests passed outrank a review's count.
  it('ranks the attempt that passes more attempts’ tests above the one its review liked better', async () => {
    const { h, merged } = await raced((h) => {
      expect(fakeDone(h.store, '1').ok).toBe(true);
      expect(fakeDone(h.store, '2').ok).toBe(true);
      reviewed(h, '1', 1);
      reviewed(h, '2', 0);
    }, { '1': 1, '2': 0 });
    expect(merged).toEqual(['1']);
    expect(lastWord(h.seen, '2')).toContain("lost to #1 — passed 0 of 2 attempts' tests · 0 must-fix left");
  });

  // Seen live, 2026-11-29, in both orders: a review's must-fix now goes back into the attempt's own session, with no
  // fix task. Read first, that attempt ran on and the race — which heard only reviews — never decided. Read last, the
  // race named a winner 40 ms after the attempt was told what to fix.
  describe('with an attempt its review sent back into its own session', () => {
    const PENDING = 'review feedback pending for task #1 — continuing in its saved session';
    // Not the commit the fixture's own `task.done` ends on (`completion-fixture.ts`).
    const OTHER_COMMIT = 'b'.repeat(40);
    /** A race of two, both done. Attempt 1's review leaves one must-fix and sends it back, read `first` or `last`;
     *  attempt 2's leaves `rival`. Then attempt 1 is done `again`: on the commit its review read, or on another. */
    const sentBack = async (o: { readonly read: 'first' | 'last'; readonly again: 'unchanged' | 'changed' | 'not continued'; readonly rival?: number }) => {
      const { h, merged, merge } = await twoRacing();
      const races = createRaces({ store: h.store, bus: h.bus, merge });
      const tick = (): Promise<void> => new Promise((r) => { setTimeout(r, 0); });
      const doneOn = (id: string): string => {
        expect(fakeDone(h.store, id, {}, h.bus).ok).toBe(true);
        return h.seen.filter((e): e is Extract<Stamped, { type: 'task.done' }> => e.type === 'task.done' && e.taskId === id).at(-1)?.completion?.head ?? '';
      };
      const head = doneOn('1');
      doneOn('2');
      if (o.read === 'last') reviewed(h, '2', o.rival ?? 0);
      reviewed(h, '1', 1);
      // What `fix-line.ts fixInSession` does next, before the session runs again; the review's row says what it read.
      h.store.updateTask('1', { lastAction: PENDING, review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: o.again === 'changed' ? OTHER_COMMIT : head } });
      if (o.read === 'first') reviewed(h, '2', o.rival ?? 0);
      await tick();
      const whileRunning = [...merged];
      if (o.again === 'not continued') {
        const detail = 'review feedback could not continue task #1: its session is gone';
        h.store.updateTask('1', { lastAction: detail });
        h.bus.emit({ type: 'task.alert', taskId: '1', kind: 'no-start', detail });
      } else {
        // Its session done again: its row's last word is its run's own, and its `task.done` is all the race hears.
        h.store.updateTask('1', { lastAction: '' });
        doneOn('1');
      }
      await tick();
      return { h, races, tick, whileRunning, merged };
    };
    /** `sentBack`, its race over: nothing merged while attempt 1 ran on, then its rival. */
    const rivalWon = async (o: Parameters<typeof sentBack>[0]): Promise<Awaited<ReturnType<typeof sentBack>>> => {
      const r = await sentBack(o);
      r.races.stop();
      expect([r.whileRunning, r.merged]).toEqual([[], ['2']]);
      return r;
    };

    it.each([['first'], ['last']] as const)('decides nothing while it runs on (read %s), and decides when it is done again on the commit its review read', async (read) => {
      // It changed nothing, so no review follows: its must-fix stands, and its rival goes out.
      const r = await rivalWon({ read, again: 'unchanged' });
      expect(lastWord(r.h.seen, '1')).toContain('race r1: lost to #2 — 1 must-fix left');
    });

    it('waits for its fresh review where it is done again on another commit, and judges it by that review', async () => {
      // Its rival's review left one must-fix too. Its own old count is of work that is gone.
      const r = await sentBack({ read: 'first', again: 'changed', rival: 1 });
      expect(r.merged).toEqual([]);
      reviewed(r.h, '1', 0);
      await r.tick();
      r.races.stop();
      expect(r.merged).toEqual(['1']);
      expect(lastWord(r.h.seen, '2')).toContain('race r1: lost to #1 — 1 must-fix left');
    });

    it('decides on what stands where its session could not be continued', async () => {
      await rivalWon({ read: 'last', again: 'not continued' });
    });
  });

  /** A race of two finished attempts, each `[id, must-fix]` of a list read while one Briefy ran, and what each Briefy in turn merged. */
  const acrossRestarts = async (lives: readonly (readonly (readonly [string, number])[])[], before: (h: ReturnType<typeof bootHarness>) => void = () => undefined) => {
    const { h, merged, merge } = await twoRacing(), took: string[][] = [];
    for (const id of ['1', '2']) expect(fakeDone(h.store, id).ok).toBe(true);
    before(h);
    for (const read of lives) {
      const had = merged.length;
      await oneBriefy({ store: h.store, bus: h.bus, merge }, () => { for (const [id, left] of read) reviewed(h, id, left); });
      took.push(merged.slice(had));
    }
    return { h, took };
  };

  it('counts a review read before a restart, and decides once the other attempt is read after it', async () => {
    const { h, took } = await acrossRestarts([[['1', 2]], [['2', 0]]]);
    expect([took, lastWord(h.seen, '1').startsWith('race r1: lost to #2 — 2 must-fix left')]).toEqual([[[], ['2']], true]);
  });

  it('is decided at the start where nothing was left to hear, and never again, whatever is read later', async () => {
    const { h, took } = await acrossRestarts([[], [], [['2', 0]]], (h) => { reviewed(h, '1', 1); reviewed(h, '2', 2); });
    expect([took, h.seen.filter((e) => e.type === 'task.alert' && e.kind === 'no-take').length]).toEqual([[['1'], [], []], 2]);
  });

  it('is left as it is at the start where an attempt was merged by hand', async () => {
    const { took } = await acrossRestarts([[]], (h) => { reviewed(h, '1', 0); reviewed(h, '2', 0); expect(h.store.updateTask('1', { state: 'merged' }).ok).toBe(true); });
    expect(took).toEqual([[]]);
  });

  it('never ships an attempt that failed, however cheap — and decides nothing before all have settled', async () => {
    const { merged } = await raced((h) => {
      expect(fakeDone(h.store, '2', { costUsd: 3 }).ok).toBe(true);
      reviewed(h, '2', 1);
      h.store.updateTask('1', { state: 'failed' });
      h.bus.emit({ type: 'task.failed', taskId: '1', message: 'broke' });
    });
    expect(merged).toEqual(['2']);
  });
});

// Two cuts, one tap: where every finished attempt made a result Briefy drew, which is better is yours to say.
describe('a race of results to look at', () => {
  /** A race of two finished attempts, the first with two must-fix and the second clean, each verified with what its
   *  `deck` check kept: what was merged, the card you were asked, and the harness. */
  const drawn = async (kept: readonly (readonly KeptFile[])[], answer: string | Error, o: { readonly profile?: Profile; readonly meanwhile?: (h: ReturnType<typeof bootHarness>) => void } = {}) => {
    const { h, merged, merge } = await twoRacing();
    const asked: { readonly text: string; readonly options: readonly string[] }[] = [];
    const dial = o.profile;
    const pick = (text: string, options: readonly string[]): Promise<string> => { asked.push({ text, options }); o.meanwhile?.(h); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); };
    await oneBriefy({ store: h.store, bus: h.bus, merge, pick, ...(dial === undefined ? {} : { profile: () => dial }) }, () => {
      kept.forEach((files, i) => {
        const taskId = String(i + 1);
        expect(fakeDone(h.store, taskId).ok).toBe(true);
        h.store.appendEvent({ type: 'task.verified', taskId, passed: true, checks: [{ name: 'deck', ok: true, evidence: 'built', rule: '', kept: [...files] }], seq: 900 + i, at: 900 + i });
      });
      reviewed(h, '1', 2);
      reviewed(h, '2', 0);
    });
    return { h, merged, asked };
  };

  it('asks you, each result with where its sheet is, and takes your pick whatever the evidence says', async () => {
    const { h, merged, asked } = await drawn([[deckKept('ab', 7)], [deckKept('cd', 6)]], '#1');
    expect(asked).toEqual([{ options: ['#2', '#1'], text: [
      'race r1: each result passed its checks, and each is drawn on a sheet. Which is the better one is yours to say: open each sheet, then pick.',
      '#2 (raw-openai) — out/deck.pdf 6 pages · its pages → artifacts/cd/x/sheet.png · 0 must-fix left',
      '#1 (codex) — out/deck.pdf 7 pages · its pages → artifacts/ab/x/sheet.png · 2 must-fix left',
    ].join('\n') }]);
    expect([merged, lastWord(h.seen, '2'), lastWord(h.seen, '1')]).toEqual([['1'], 'race r1: lost to #1 — you picked #1', 'race r1: won — you picked it']);
  });

  it.each([['a card that came down', WITHDRAWN], ['a card nobody was there for', NO_CLIENT], ['a pick that failed', new Error('no asker')]])('leaves it to the evidence on %s, and says so', async (_what, answer) => {
    const { h, merged } = await drawn([[deckKept('ab', 7)], [deckKept('cd', 6)]], answer);
    expect(merged).toEqual(['2']);
    expect(lastWord(h.seen, '1').startsWith('race r1: lost to #2 — nobody picked, so the evidence did: 2 must-fix left')).toBe(true);
  });

  it('asks nobody on full-auto: the evidence decides, as it always has', async () => {
    const { merged, asked } = await drawn([[deckKept('ab', 7)], [deckKept('cd', 6)]], '#1', { profile: 'full-auto' });
    expect([asked, merged]).toEqual([[], ['2']]);
  });

  it('never takes a pick that stopped being done while the card stood', async () => {
    const { h, merged } = await drawn([[deckKept('ab', 7)], [deckKept('cd', 6)]], '#1', { meanwhile: (h) => { expect(h.store.updateTask('1', { state: 'failed' }).ok).toBe(true); } });
    expect(merged).toEqual(['2']);
    expect(lastWord(h.seen, '2')).toContain('race r1: won — #1 is no longer done, so the evidence did: ');
  });

  it('is the evidence’s alone where an attempt made nothing Briefy drew', async () => {
    const book: KeptFile = { path: 'out/model.xlsx', sha256: 'ef'.repeat(32), bytes: 1, facts: { sheets: 1, formulas: 1, errors: 0, unworked: 0 } };
    const { h, merged, asked } = await drawn([[book], [deckKept('cd', 6)]], '#1');
    expect([asked, merged]).toEqual([[], ['2']]);
    expect(lastWord(h.seen, '1')).toContain('race r1: lost to #2 — 2 must-fix left');
  });
});
