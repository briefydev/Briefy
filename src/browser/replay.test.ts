import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { SessionRow } from '../memory/store-sessions.js';
import { createCalls } from './calls.js';
import { z } from 'zod';
import { recordedEvent, type Answer, type Asked, type Fact, type RecordedEvent, type Step } from './protocol.js';
import { browsed, ID } from './recording-fixture.js';
import { replayAll, replaySaid, replaySession, replaySelected, replayWords, recordingChoices, type Replayed } from './replay.js';
import { readSession } from './session-read.js';

const TAB = 3;
const LIVE = 'http://127.0.0.1:61022';
const FIVE_MS = 5;

const row = (id: number): SessionRow => ({ id, at: 1000, origin: 'http://127.0.0.1', repo: '/home/me/app', hash: `h${String(id)}`, href: 'http://127.0.0.1:5173/list', steps: 6, bytes: 100 });

type Rig = { readonly replayed: (events: readonly RecordedEvent[]) => void; readonly runs: unknown[][]; readonly asked: Asked[]; readonly recorded: Map<number, readonly RecordedEvent[]>; readonly link: { readonly ask: (c: Asked) => Promise<Result<Answer, string>>; readonly onFact: ReturnType<typeof createCalls>['onFact'] }; readonly recorder: { readonly take: (tabId: number) => Promise<Result<{ readonly done: () => Promise<readonly RecordedEvent[]> }, string>>; readonly events: (id: number) => readonly RecordedEvent[] | null; readonly sessions: () => readonly SessionRow[] } };

/** A link by script: the reader tab navigated and settled, every run answered by `run`, the replay's own
 *  recording handed back when the tab is let go — and a recorder whose take is the same script. */
const rig = (o: { readonly run?: (steps: unknown[], n: number) => Extract<Answer, { of: 'run' }>; readonly rows?: readonly SessionRow[] } = {}): Rig => {
  const calls = createCalls();
  const asked: Asked[] = [];
  const runs: unknown[][] = [];
  const recorded = new Map<number, readonly RecordedEvent[]>([[1, browsed()]]);
  let replayedEvents: readonly RecordedEvent[] = browsed();
  const push = (fact: Fact): void => { calls.pushed(TAB, fact); };
  const ran = o.run ?? ((steps: readonly Step[]): Answer => ({ of: 'run', done: steps.length, error: '', facts: [] }));
  const answer = (c: Asked): Answer => {
    if (c.type === 'close') return { of: 'closed', tabId: c.tabId ?? TAB };
    if (c.type === 'cdp') return { of: 'cdp', result: {}, event: null };
    return answerRest(c);
  };
  const answerRest = (c: Exclude<Asked, { type: 'close' | 'cdp' }>): Answer => {
    switch (c.type) {
      case 'navigate':
        return { of: 'navigate', tabId: TAB, url: c.url };
      case 'run':
        runs.push(c.steps);
        return ran(c.steps, runs.length);
      case 'record':
        return { of: 'record', tabs: 1 };
      case 'snapshot':
        return { of: 'snapshot', refs: [], text: '', more: 0 };
      case 'get_text':
        return { of: 'get_text', title: '', text: '', table: null };
      case 'replay':
        return { of: 'replay', results: [] };
      case 'viewport':
        return { of: 'viewport', width: c.width, height: c.height };
      case 'capture':
        return { of: 'capture', image: '', width: 0, height: 0 };
      case 'press':
        return { of: 'press', trusted: false };
    }
  };
  const link = {
    ask: async (c: Asked): Promise<Result<Answer, string>> => {
      asked.push(c);
      if (c.type === 'navigate') {
        await sleep(FIVE_MS);
        push({ kind: 'route', data: { url: c.url } });
        setTimeout(() => { push({ kind: 'idle', data: { ms: 500 } }); }, FIVE_MS);
      }
      return ok(answer(c));
    },
    onFact: calls.onFact,
  };
  const recorder = {
    take: (tabId: number) => {
      asked.push({ type: 'record', on: true, tabId, shots: false });
      return Promise.resolve(ok({ done: () => { asked.push({ type: 'record', on: false, tabId, shots: false }); return Promise.resolve(replayedEvents); } }));
    },
    events: (id: number) => recorded.get(id) ?? null,
    sessions: () => o.rows ?? [row(1)],
  };
  return { replayed: (events) => { replayedEvents = events; }, runs, asked, recorded, link, recorder };
};

const deps = (r: Rig): Parameters<typeof replaySession>[0] => ({ link: r.link, recorder: r.recorder, odiff: null, log: () => undefined });
const outcome = async (r: Rig, id = 1): Promise<Replayed> => {
  const got = await replaySession(deps(r), row(id), LIVE);
  if (!got.ok) throw new Error(got.error);
  return got.value;
};

/** The events with a piece of their text swapped: the recording as it would be on another build. */
const reworded = (events: readonly RecordedEvent[], swaps: readonly (readonly [string, string])[]): readonly RecordedEvent[] => {
  const text = swaps.reduce((t, [from, to]) => t.replaceAll(from, to), JSON.stringify(events));
  const parsed = z.array(recordedEvent).safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error('not events');
  return parsed.data;
};
/** The same browsing on the new build, with one label and one route changed. */
const changed = (): readonly RecordedEvent[] => reworded(browsed(), [[`{"type":3,"id":${String(ID.h1Text)},"textContent":"List"}`, `{"type":3,"id":${String(ID.h1Text)},"textContent":"Todo list"}`], ['/list/settings"', '/list/preferences"']]);

describe('a recording replayed (T7)', () => {
  it('runs the recorded steps by their words on the app where it lives now, records the tab meanwhile, and finds no diff when nothing changed', async () => {
    const r = rig();
    const out = await outcome(r);
    // The replay's tab is its own (T42): the navigate names the caller.
    expect(r.asked[0]).toEqual({ type: 'navigate', url: `${LIVE}/list`, caller: 'replay' });
    expect(r.asked.some((c) => c.type === 'record' && c.on && c.tabId === TAB)).toBe(true);
    expect(r.runs.map((s) => s[0])).toEqual([{ step: 'type', name: 'New item', role: 'textbox', text: 'Buy milk' }, { step: 'click', name: 'Add', role: 'button' }, { step: 'click', name: 'Settings', role: 'link' }, { step: 'select', name: 'Theme', role: 'combobox', value: 'Dark' }, { step: 'click', name: 'Save', role: 'button' }]);
    expect(r.runs.map((s) => [s.length, JSON.stringify(s[1])])).toEqual(Array.from({ length: 5 }, () => [2, '{"step":"wait","signal":"idle"}']));
    expect(out).toEqual({ session: { id: 1, at: 1000, href: 'http://127.0.0.1:5173/list', steps: 6 }, steps: ['type "New item" "Buy milk"', 'click "Add"', 'click "Settings"', 'select "Theme" "Dark"', 'click "Save"'], diffs: [], verified: true, why: '', pixels: 'no odiff on this machine' });
    expect(replaySaid(out)).toEqual(['recording 1 · 6 steps · no diffs · pixels: no odiff on this machine']);
  });

  it('reports one label and one route changed as exactly those two diffs, with no model asked', async () => {
    const r = rig();
    r.replayed(changed());
    const out = await outcome(r);
    expect(out.diffs).toEqual([{ at: 0, kind: 'dom', before: 'List', after: 'Todo list' }, { at: 3, kind: 'route', before: '/list/settings', after: '/list/preferences' }]);
    expect(out.verified).toBe(true);
    expect(replaySaid(out)).toEqual(['recording 1 · 6 steps · 2 diffs · pixels: no odiff on this machine', '  step 0 dom: − List + Todo list', '  step 3 route: − /list/settings + /list/preferences']);
  });

  it('ends at a step whose element the page no longer has with `could not verify`, not a failure, and says which steps were not replayed', async () => {
    const r = rig({ run: (steps, n) => (n === 3 ? { of: 'run', done: 0, error: 'step 1 click: nothing called link "Settings" on this page', facts: [] } : { of: 'run', done: steps.length, error: '', facts: [] }) });
    r.replayed(readSessionEvents(2));
    const out = await outcome(r);
    expect(out.verified).toBe(false);
    expect(out.why).toBe('could not verify: step 3 click "Settings": nothing called link "Settings" on this page — steps 3–5 not replayed');
    expect(r.runs.length).toBe(3);
    expect(out.diffs).toEqual([]);
    expect(replaySaid(out)[0]).toBe('recording 1 · 6 steps · could not verify: step 3 click "Settings": nothing called link "Settings" on this page — steps 3–5 not replayed · pixels: no odiff on this machine');
  });

  it('never replays a masked password, and says a recording that left the store', async () => {
    const r = rig();
    const masked = reworded(browsed(), [['"text":"Buy milk"', '"text":"********"']]);
    r.recorded.set(1, masked);
    const out = await outcome(r);
    expect(r.runs.length).toBe(0);
    expect(out.why).toBe('could not verify: step 1 type "New item" "********": the recorder masked what was typed — a password is never recorded, so never replayed — steps 1–5 not replayed');
    const gone = await outcome(r, 9);
    expect(gone.why).toBe('could not verify: recording 9 is not on the store any more');
  });

  it('sizes the tab to the recorded viewport only where pixels are compared', async () => {
    const plain = rig();
    await outcome(plain);
    expect(plain.asked.some((c) => c.type === 'viewport')).toBe(false);
    const withOdiff = rig();
    const got = await replaySession({ ...deps(withOdiff), odiff: '/nowhere/odiff' }, row(1), LIVE);
    expect(withOdiff.asked.find((c) => c.type === 'viewport')).toEqual({ type: 'viewport', tabId: TAB, width: 1280, height: 720 });
    // The one picture both sides have is put to odiff — which is not there — and the diff says so, not a crash.
    expect(got.ok && got.value.pixels).toBe('compared');
    expect(got.ok && got.value.diffs).toEqual([{ at: 2, kind: 'pixels', before: '', after: 'not compared: odiff exited -1' }]);
  });

  it('replays every recording of the app under the repo, newest first', async () => {
    const r = rig({ rows: [row(1), row(1)] });
    const all = await replayAll(deps(r), { repo: '/home/me/app', live: LIVE });
    expect(all.map((x) => x.session.id)).toEqual([1, 1]);
    expect(r.asked.filter((c) => c.type === 'navigate').length).toBe(2);
  });
});

/** The replay's own recording cut short: the tab recorded up to the step that failed. */
const readSessionEvents = (moments: number): readonly RecordedEvent[] => {
  const s = readSession(browsed());
  const upTo = s.moments.slice(0, moments + 1);
  const last = upTo.at(-1);
  const events = browsed();
  // Every event up to the click that begins the moment after the last kept one.
  const cut = last?.step === null ? 2 : events.findIndex((_, i) => i > 2 && readSession(events.slice(0, i + 1)).moments.length > moments + 1);
  return events.slice(0, cut < 0 ? events.length : cut);
};

it('lists real recordings and replays only the chosen saved visit', async () => {
  const r = rig({ rows: [row(1), row(2)] });
  r.recorded.set(2, browsed());
  expect(recordingChoices([row(1), row(2)]).map((c) => c.value)).toEqual(['all', '#1', '#2']);
  expect(replayWords([LIVE, '#2'])).toEqual({ url: LIVE, recording: '#2' });
  expect(replayWords(['#2'])).toEqual({ url: '', recording: '#2' });
  const result = await replaySelected(deps(r), { repo: '/home/me/app', live: LIVE, recording: '#2' });
  expect(result).toContain('recording 2');
  expect(result).not.toContain('recording 1');
  expect(r.asked.filter((a) => a.type === 'navigate')).toHaveLength(1);
  const refused = await replaySelected(deps(r), { repo: '/home/me/app', live: LIVE, recording: '#9' });
  expect(refused).toContain('no longer available');
  expect(r.asked.filter((a) => a.type === 'navigate')).toHaveLength(1);
});
