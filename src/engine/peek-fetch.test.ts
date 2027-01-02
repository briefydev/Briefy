// The card's peek is read once per finish and attachment (task row 62): one `task.hunks` call, never again on a redraw,
// none for a task already merged, read again after a switch or a round that ran it again, and an answer from before a
// switch dropped.
import { describe, expect, it } from 'vitest';
import { fakeClient, TEST_CAPS } from '../evals/frame-fixture.js';
import { asStamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { MAX_TRANSCRIPT_LINES } from '../ui/keys.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import type { Keyed, Screen } from '../ui/state.js';
import { initial } from '../ui/state.js';
import { attachmentReads, type Attachment } from './attach.js';
import { peekEffect } from './peek-fetch.js';
import { createSession } from './session.js';
import { landed } from './switch.js';

const finished = (task: string, seq: number): Keyed => ({ kind: 'pair', key: `done:${task}`, ink: 'accent', verb: `#${task}`, subject: 'slug trims spaces', fact: '', result: 'verified', right: 'd diff · m merge', task, seq });
const merged = (task: string, seq: number): Keyed => ({ kind: 'pair', key: `merged:${task}`, ink: 'accent', verb: `#${task}`, subject: 'merged', fact: '', result: '', right: '', task, seq });
const ANSWER = { checkout: '/w', files: [{ file: 'slug.sh', added: 1, removed: 1 }], hunks: [{ index: 0, file: 'slug.sh', added: 1, removed: 1, at: 1, lines: ['-old', '+new'] }], findings: [], reviewer: '' };

const attachment = (repo: string): Attachment => ({ repo, candidate: 'front', adapters: [], pending: [], fronts: null, board: [], profile: 'manual', tail: [] });
const done = (taskId: string, seq: number) => asStamped({ type: 'task.done', taskId, summary: 'slug trims spaces', confidence: null, workerId: `w${taskId}` }, { seq });

/** A client whose answers wait until `answer()` lets them go, so a switch can land in between. */
const stand = (lines: readonly Keyed[]) => {
  // The peek's reads, and apart from them what `/merge` would meet (`task.conflicts`), which follows each.
  const calls: string[] = [], conflicts: string[] = [];
  const held: (() => void)[] = [];
  // `held`: each answer waits in `waiting` until the test lets it go, in any order.
  let said: Result<unknown, string> | 'held' = ok({ said: '' });
  const waiting: ((r: Result<unknown, string>) => void)[] = [];
  const client = {
    ...fakeClient(() => null).client,
    call: (method: string, params?: unknown) => {
      if (method === 'task.conflicts') {
        conflicts.push(JSON.stringify(params));
        const now = said;
        return now === 'held' ? new Promise<Result<unknown, string>>((resolve) => { waiting.push(resolve); }) : Promise.resolve(now);
      }
      calls.push(`${method} ${JSON.stringify(params)}`);
      return new Promise<Result<unknown, string>>((resolve) => { held.push(() => { resolve(ok(ANSWER)); }); });
    },
  };
  const s = createSession({ ...attachment('/a'), client, caps: TEST_CAPS }, { cols: 100, rows: 30 });
  const show = (screen: Partial<Screen>): void => { s.set({ screen: { ...s.state().screen, ...screen } }); };
  show({ lines });
  const run = peekEffect({
    client, state: s.state, setExtra: s.setExtra,
    asked: attachmentReads(s, () => undefined).asked,
    changed: () => undefined,
  });
  const answer = async (): Promise<void> => {
    for (const go of held.splice(0)) go();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { s, show, run, calls, conflicts, says: (r: Result<unknown, string> | 'held') => { said = r; }, waiting, extra: () => s.state().extra, answer, attach: () => { s.reattach(attachment('/a')); show({ lines }); } };
};

const started = (lines: readonly Keyed[] = [finished('1', 1)]) => {
  const h = stand(lines);
  h.run();
  return h;
};
const answered = async () => {
  const h = started();
  await h.answer();
  return h;
};
const expectPeeks = (h: ReturnType<typeof stand>, peeks: Extra['peeks'], reads: number): void => {
  expect(h.extra().peeks).toEqual(peeks);
  expect(h.calls).toHaveLength(reads);
};
const expectOwners = (h: ReturnType<typeof stand>, tasks: readonly string[], reads: number): void => {
  expect(Object.keys(h.extra().peeks).sort()).toEqual([...tasks].sort());
  expect(h.calls).toHaveLength(reads);
};
const expectRetired = (h: ReturnType<typeof stand>, reads: number): void => {
  expectPeeks(h, {}, reads);
  expect(h.s.state().places['/a']?.cache.peeks).toEqual({});
};

describe('the card\'s peek', () => {
  it('reads a finished task\'s change once, however often the screen changes', async () => {
    const s = stand([finished('1', 1)]);
    s.run();
    s.run();
    await s.answer();
    expect(s.calls).toEqual(['task.hunks {"taskId":"1"}']);
    // Changed on purpose (2026-10-22): the peek keeps the whole change's totals, what the decision to merge it says.
    expect(s.extra().peeks['1']).toEqual({ file: 'slug.sh', files: 1, lines: ['-old', '+new'], totals: { files: 1, added: 1, removed: 1 }, conflicts: '' });
  });

  // The developer drive, 2026-12-10: a fix round ran #13 again, and its second offer said the first finish's `+118 −2`.
  it('reads a task again when it finishes again after running', async () => {
    const s = stand([finished('1', 1)]);
    s.run();
    await s.answer();
    const running: Keyed = { kind: 'pair', key: 'done:1', ink: 'accent', verb: '#1', subject: 'slug trims spaces', fact: '', result: '', right: '', task: '1', live: { taskId: '1', says: 'doing' }, seq: 1 };
    s.show({ lines: [running] });
    s.run();
    s.show({ lines: [finished('1', 1)] });
    s.run();
    s.run();
    expect(s.calls).toEqual(['task.hunks {"taskId":"1"}', 'task.hunks {"taskId":"1"}']);
  });

  it('never reads a task that is merged already, and only the newest cards', () => {
    expect((() => { const s = stand([finished('1', 1), merged('1', 2)]); s.run(); return s.calls; })()).toEqual([]);
    const many = stand(['1', '2', '3', '4', '5'].map((t, i) => finished(t, i)));
    many.run();
    expect(many.calls.map((c) => c.replace(/\D/gu, ''))).toEqual(['3', '4', '5']);
  });

  it('reads again on a new attachment, and drops an answer that lands after the switch', async () => {
    const s = stand([finished('1', 1)]);
    s.run();
    s.attach();
    await s.answer();
    expect(s.extra().peeks).toEqual({});
    s.run();
    await s.answer();
    expect(s.calls).toHaveLength(2);
    expect(s.extra().peeks['1']?.file).toBe('slug.sh');
  });

  it('puts an answer for a project since left where the session\'s router says, never on screen', async () => {
    const put: Extra[] = [];
    let answer: () => void = () => undefined;
    let drawn = 0;
    const run = peekEffect({
      client: { call: () => new Promise((go) => { answer = () => { go(ok(ANSWER)); }; }) },
      state: () => ({ screen: { ...initial('front'), lines: [finished('1', 1)] }, attached_seq: 1, extra: emptyExtra, attached: { repo: '/a' } }),
      setExtra: () => { drawn += 1; },
      changed: () => { drawn += 1; },
      asked: () => ({ folder: '/a', here: () => false, put: (f) => { put.push(f(emptyExtra)); return false; } }),
    });
    run();
    answer();
    await new Promise((r) => setTimeout(r, 0));
    expect([put.map((x) => x.peeks['1']?.file), drawn]).toEqual([['slug.sh'], 0]);
  });

  it('retires peeks as the bounded conversation advances', async () => {
    const h = stand([]);
    const count = MAX_TRANSCRIPT_LINES + 12;
    for (let i = 1; i <= count; i += 1) {
      h.s.event(done(String(i), i));
      h.run();
      await h.answer();
    }
    const retained = h.s.state().screen.lines.flatMap((l) => l.kind === 'pair' && l.task !== undefined ? [l.task] : []);
    expect(h.s.state().screen.lines).toHaveLength(MAX_TRANSCRIPT_LINES);
    expect(h.s.state().screen.older).toBe(true);
    expectOwners(h, retained, count);
    h.s.reattach(attachment('/b'));
    expect(Object.keys(h.s.state().places['/a']?.cache.peeks ?? {}).sort()).toEqual([...retained].sort());
    expect(h.s.restore('/a')).toBe(true);
    expectOwners(h, retained, count);
    for (let i = 0; i < MAX_TRANSCRIPT_LINES; i += 1) h.s.dispatch({ type: 'local.note', text: `later ${String(i)}` });
    h.run();
    expectPeeks(h, {}, count);
    h.s.reattach(attachment('/b'));
    expectRetired(h, count);
  });

  it('keeps older referenced peeks outside the read window without extra reads', async () => {
    const h = await answered();
    const original = h.extra().peeks;
    h.show({ lines: ['1', '2', '3', '4'].map((id, i) => finished(id, i)) });
    h.run();
    await h.answer();
    const kept = h.extra().peeks;
    expect(Object.keys(kept)).toEqual(['1', '2', '3', '4']);
    h.run();
    expect(h.extra().peeks).toBe(kept);
    expect(h.calls).toHaveLength(4);
    h.show({
      lines: [merged('1', 5), { kind: 'compiled', taskId: '4', task: 'still retained', constraints: [], doneWhen: [], mode: 'implement', started: true, seq: 6 }],
      questions: [{ questionId: 'q2', taskId: '2', repo: '/a', text: 'keep?', options: [] }],
      closing: [{ questionId: 'q3', taskId: '3', repo: '/a', text: 'sent', options: [] }],
    });
    h.run();
    expect(h.extra().peeks).toBe(kept);
    h.show({ lines: [finished('1', 6)], questions: [{ questionId: 'foreign', taskId: '4', repo: '/b', text: 'elsewhere', options: [] }], closing: [] });
    h.run();
    expectPeeks(h, original, 4);
    h.s.reattach(attachment('/b'));
    expect(h.s.restore('/a')).toBe(true);
    expectPeeks(h, original, 4);
  });

  it('does not reinstall a retired peek when its delayed answer arrives', async () => {
    const h = started();
    h.s.dispatch({ type: 'local.clear' });
    h.run();
    await h.answer();
    expectPeeks(h, {}, 1);
  });

  it('prunes a project on departure and rejects retired answers in its cache', async () => {
    const h = await answered();
    h.show({ lines: [finished('1', 1), finished('2', 2)] });
    h.run();
    h.s.dispatch({ type: 'local.clear' });
    // A switch can save the room before the next effects pass prunes its peeks.
    h.s.reattach(attachment('/b'));
    expect(h.s.state().places['/a']?.cache.peeks).toEqual({});
    h.show({ lines: [finished('2', 1)] });
    await h.answer();
    expectRetired(h, 2);
  });

  it('routes a valid delayed peek to its retained project and restores it synchronously', async () => {
    const h = started();
    h.s.reattach(attachment('/b'));
    await h.answer();
    expect(h.s.state().places['/a']?.cache.peeks['1']?.file).toBe('slug.sh');
    expectPeeks(h, {}, 1);
    expect(h.s.restore('/a')).toBe(true);
    expect(h.extra().peeks['1']?.file).toBe('slug.sh');
    expect(h.calls).toHaveLength(1);
    // Attachment replay starts with an empty screen, then rebuilds the retained references.
    landed(h.s, { ...attachment('/a'), tail: [done('1', 1)] }, []);
    expect(h.extra().peeks['1']?.file).toBe('slug.sh');
    h.run();
    expect(h.extra().peeks['1']?.file).toBe('slug.sh');
    await h.answer();
    expect(h.extra().peeks['1']?.file).toBe('slug.sh');
    expect(h.calls).toHaveLength(2);
  });
});

// The card's conflict line rides on its peek: asked once the peek is in, again when the cards waiting on a merge change or
// the terminal takes focus back, and never on a redraw. A daemon that does not know the method draws nothing.
describe('what /merge would meet, on the card', () => {
  const line = 'it conflicts with main in a b.ts · /merge 1 files a task that brings main into it and keeps both sides';
  /** The cards' peeks read, and their conflicts asked once, the daemon answering `said`. */
  const peeked = async (said: Result<unknown, string> | 'held', lines: readonly Keyed[] = [finished('1', 1)]): Promise<ReturnType<typeof stand>> => {
    const h = stand(lines);
    h.says(said);
    h.run();
    await h.answer();
    return h;
  };
  /** The terminal's focus lost or taken back, and the effect run on it. */
  const focus = (h: ReturnType<typeof stand>, to: 'in' | 'out'): void => {
    h.s.set({ ui: { ...h.s.state().ui, focused: to === 'in' } });
    h.run();
  };
  it('is asked after the peek, kept on it, and not asked again on a redraw', async () => {
    const h = await peeked(ok({ said: line }));
    expect([h.conflicts, h.extra().peeks['1']?.conflicts]).toEqual([['{"taskId":"1"}'], line]);
    h.run();
    h.run();
    expect(h.conflicts).toHaveLength(1);
  });

  it('is asked again when the terminal takes focus back, or a card waiting on a merge goes, and cleared when settled', async () => {
    const h = await peeked(ok({ said: line }), [finished('1', 1), finished('2', 2)]);
    const asked = h.conflicts.length;
    focus(h, 'out');
    expect(h.conflicts).toHaveLength(asked);
    h.says(ok({ said: '' }));
    focus(h, 'in');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.conflicts).toHaveLength(asked + 2);
    expect(h.extra().peeks['1']?.conflicts).toBe('');
    h.show({ lines: [finished('1', 1), finished('2', 2), merged('2', 3)] });
    h.run();
    expect(h.conflicts).toHaveLength(asked + 3);
  });

  // The card had answered '' and the user's `/merge` then came back red: the answer was asked before that red, so it
  // goes at once and the card says the client's own red until an answer asked after the red is in.
  it('drops an answer asked before a red merge of the card, and asks again after it', async () => {
    const h = await peeked(ok({ said: '' }));
    const asked = h.conflicts.length;
    h.show({ redOnMerge: { '1': { into: 'main', checks: ['test'] } } });
    h.run();
    expect([h.conflicts.length, h.extra().peeks['1']?.conflicts]).toEqual([asked + 1, undefined]);
    await new Promise((r) => setTimeout(r, 0));
    h.run();
    expect([h.conflicts.length, h.extra().peeks['1']?.conflicts]).toEqual([asked + 1, '']);
  });

  it('keeps the newest ask’s answer where an older one arrives after it', async () => {
    const h = await peeked('held');
    focus(h, 'out');
    focus(h, 'in');
    const [older, newer] = h.waiting;
    newer?.(ok({ said: '' }));
    older?.(ok({ said: line }));
    await new Promise((r) => setTimeout(r, 0));
    expect([h.waiting.length, h.extra().peeks['1']?.conflicts]).toEqual([2, '']);
  });

  it('draws nothing where the daemon does not know the method', async () => {
    const h = await peeked({ ok: false, error: 'unknown method: task.conflicts' });
    expect(h.extra().peeks['1']).toBeDefined();
    expect(h.extra().peeks['1']?.conflicts).toBeUndefined();
  });
});
