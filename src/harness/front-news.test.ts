// **Routine news without a model** (task row 62, 2026-10-04). Every landing woke the front's model, and on the owner's
// store 81 such turns called no tool, 69 of them paid a model ~78 output tokens to re-word a line that already named
// its next command (first token p50 2.3 s, the whole turn 3.6 s). This boots a front on a model and lands news on its
// bus: a done task and a merge are said as they landed with nothing sent to the model, and a failure is still its.
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { tempDir, tempRepo, until } from '../workers/fixture.js';
import { chatOn } from './chat-fixture.js';
import { listeningModel, onlyModel } from './model-fixture.js';
import type { Provider, StreamEvent } from '../providers/types.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { taskIn, type Store } from '../memory/store.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import type { Stamped } from '../core/events.js';
import { FRONT_ONLY, stopResumes } from '../core/words.js';
import { transcriptLines } from '../ui/conversation.js';
import { initial, reduce } from '../ui/state.js';

const WAIT_MS = 5_000;
/** Every message the model was sent, one a turn. */
const sent: string[] = [];
/** What the model answers, whatever it was sent: never the news's own words, so a local answer is told apart. */
const MODEL_SAID = 'the model reported it';
/** The one model this machine has: the front opens on it, so nothing here is the offline front's own local answer. */
const MODEL = 'plan-b:model-b';
/** …or, where a test says so, one whose tools Briefy runs: it hands a job out on its first round, and answers on the rest. */
let handsOut = false;
/** What it hands out beside the job's words. */
let handing: Readonly<Record<string, unknown>> = {};
/** The task it tells `commas` once a worker's question is put to it; '' to say it does not know. */
let answersWith = '';
const delegating = (): Provider => ({
  ...listeningModel(sent, () => MODEL_SAID), toolMode: 'dispatch', keepsHistory: false,
  // eslint-disable-next-line @typescript-eslint/require-await
  stream: async function* stream(req): AsyncGenerator<StreamEvent> {
    const last = req.messages.at(-1);
    sent.push(last?.role === 'user' ? last.content : (last?.role ?? ''));
    if (sent.length === 1) yield { type: 'tool_call', call: { id: 'c1', name: 'delegate', input: { task: 'add split', mode: 'implement', ...handing } } };
    else if (answersWith !== '' && last?.role === 'user' && last.content.includes('asks: “')) yield { type: 'tool_call', call: { id: 'c2', name: 'act', input: { verb: 'tell', id: answersWith, text: 'commas' } } };
    else yield { type: 'delta', text: MODEL_SAID };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
  },
});
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: () => onlyModel(MODEL, () => (handsOut ? delegating() : listeningModel(sent, () => MODEL_SAID))) }));

describe('the front on a model, woken by news', () => {
  // Front-door E3: news is never a model's turn — in the 24 h to 2026-10-27 13:00 129 news turns held the chat 22 min.
  // A failure is said as it is too (its line names `/resume`); the next line typed carries every piece of it.
  it('says a done task, a merge and a failure as they landed, with no model, and carries them into the next line', async () => {
    // Not the scripted login every eval boots on: that one is no model either, and is said locally whatever the news.
    const b = await chatOn(await tempRepo(), MODEL);
    const news = new Set<string>();
    const answers: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'turn.started' && e.kind === 'event') news.add(e.turnId);
      if (e.type === 'turn.delta' && news.has(e.turnId)) answers.push(e.text);
    });
    sent.length = 0;
    b.bus.emit({ type: 'task.done', taskId: '3', summary: 'added split', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    await until(() => answers.length === 1, WAIT_MS);
    b.bus.emit({ type: 'task.merged', taskId: '3', branch: 'feat/split', files: [], auto: false });
    await until(() => answers.length === 2, WAIT_MS);
    expect(sent).toEqual([]);
    expect(answers).toEqual(['task #3 done — added split · /report 3 has the details', 'task #3 merged · /report 3 has the details']);
    b.bus.emit({ type: 'task.failed', taskId: '4', message: 'verifier: test failed' });
    await until(() => answers.length === 3, WAIT_MS);
    expect(sent).toEqual([]);
    expect(answers[2]).toBe('task #4 failed — verifier: test failed · /resume 4 tries again from its checkpoint');
    // …and, where the resume door refuses a bare resume, the step it names (the fourth walk, 2026-11-29).
    b.store.ensureTask('5', 'mend the note', 'implement');
    b.store.updateTask('5', { state: 'failed', summary: 'verifier: test failed' });
    await withRetryOwner(b.store, '5', (l) => { keepRefusals(b, { taskId: '5' }, l, { refused: 'failure', status: 'failed', grant: '' }); });
    b.bus.emit({ type: 'task.failed', taskId: '5', message: 'verifier: test failed' });
    await until(() => answers.length === 4, WAIT_MS);
    expect(answers[3]).toBe('task #5 failed — verifier: test failed · /resume 5 tries again from its checkpoint');
    // The model still reads what landed: the next typed turn's state carries every line of it.
    await b.front.run('what landed?');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('task #3 merged · /report 3 has the details');
    expect(sent[0]).toContain('task #4 failed — verifier: test failed');
    await b.stop();
  });

  it('tells the chat alone how a task you stopped goes on, and says nothing of it where its goal was dropped', async () => {
    const b = await chatOn(await tempRepo(), MODEL);
    const goals = ['ship search', 'ship export'].map((words) => {
      const goal = b.store.addGoalFrom({ kind: 'typed', ref: 't0' }, words);
      if (!goal.ok) throw goal.error;
      return goal.value;
    });
    for (const [k, goalId] of goals.entries()) {
      const taskId = String(k + 7);
      b.store.ensureTask(taskId, 'add the index', 'implement');
      expect(b.store.updateTask(taskId, { goalId, state: 'failed' }).ok).toBe(true);
    }
    expect(b.store.updateGoal(goals[1] ?? '', { state: 'dropped' }).ok).toBe(true);
    let drawn = '';
    b.bus.subscribe((e) => { if (e.type === 'turn.delta') drawn += e.text; });
    sent.length = 0;
    for (const taskId of ['7', '8']) b.bus.emit({ type: 'task.failed', taskId, message: 'killed by you: stopped from the board' });
    await until(() => drawn.includes('task #8 stopped by you'), WAIT_MS);
    await b.front.idle();
    expect(drawn).not.toContain(FRONT_ONLY);
    await b.front.run('what now?');
    expect(sent).toHaveLength(1);
    expect(['task #7 stopped by you', 'task #8 stopped by you', ...['7', '8'].map((id) => `${FRONT_ONLY}${stopResumes(id)}`)].map((said) => sent[0]?.includes(said))).toEqual([true, true, true, false]);
    await b.stop();
  });

  /** The door a row keeps and the work its turn filed, read back by that turn's id. */
  const handedBy = (store: Store, id: string): readonly unknown[] => {
    const origin = taskIn(store, id)?.origin;
    return [origin?.kind, store.workFrom(origin?.ref ?? '')];
  };

  /** A chat on `dial` that has handed out one job, and that job's id. */
  const handedOn = async (dial: 'full-auto' | 'manual', at?: { readonly repo: string; readonly db: string }): Promise<{ readonly b: Awaited<ReturnType<typeof chatOn>>; readonly id: string }> => {
    const b = await chatOn(at?.repo ?? await tempRepo(), MODEL, at?.db);
    // With no workers a job fails as it starts, and that news could wake the chat before the test's own does.
    vi.spyOn(b.tasks, 'start').mockReturnValue(undefined);
    sent.length = 0;
    const ran = await b.front.run('add split');
    expect(ran.ok && ran.value.filed).toHaveLength(1);
    if (dial === 'manual') await b.front.run('/mode manual');
    return { b, id: (ran.ok ? ran.value.filed[0] : undefined) ?? '' };
  };

  /** On full-auto and on manual: the front hands out one job, now running; `news` lands on its bus — first what must not
   *  wake it, then what may — and `said` is checked against what the model was sent after, on full-auto alone. */
  const onBothDials = async (news: (b: Awaited<ReturnType<typeof chatOn>>, id: string) => { readonly quiet: () => void; readonly landed: () => void }, said: (line: string, id: string) => boolean): Promise<void> => {
    handsOut = true;
    for (const dial of ['full-auto', 'manual'] as const) {
      const { b, id } = await handedOn(dial), before = sent.length;
      expect(handedBy(b.store, id)).toEqual(['delegated', { ok: true, value: [id] }]);
      b.store.updateTask(id, { state: 'running' });
      const lands = news(b, id);
      lands.quiet();
      await b.front.idle();
      expect(sent).toHaveLength(before);
      lands.landed();
      if (dial === 'full-auto') await until(() => sent.length > before, WAIT_MS);
      await b.front.idle();
      expect(sent.slice(before).map((line) => said(line, id))).toEqual(dial === 'full-auto' ? [true] : []);
      await b.stop();
    }
    handsOut = false;
  };

  it('takes one turn of its own once the work it handed out has ended, on full-auto alone', async () => {
    await onBothDials((b, id) => ({
      // Another task's news is not the end of this one.
      quiet: () => { b.bus.emit({ type: 'task.failed', taskId: '99', message: 'verifier: test failed' }); },
      landed: () => {
        b.store.updateTask(id, { state: 'failed', summary: 'verifier: test failed' });
        b.bus.emit({ type: 'task.failed', taskId: id, message: 'verifier: test failed' });
      },
    }), (line, id) => line.includes(`the work you handed out has ended — #${id}: failed`) && line.includes(`task #${id} failed`));
  });

  /** That job goes on through `states`, and its merge is said. */
  const lands = (b: Awaited<ReturnType<typeof chatOn>>, id: string, states: readonly string[]): void => {
    for (const state of states) expect(b.store.updateTask(id, { state }).ok).toBe(true);
    b.bus.emit({ type: 'task.merged', taskId: id, branch: 'feat/split', into: 'main', files: ['split.ts'], auto: true });
  };

  it('writes the closing words of work that waited on you and went on, once each time it comes to rest', async () => {
    handsOut = true;
    const { b, id } = await handedOn('full-auto'), before = sent.length, heard: Stamped[] = [];
    b.bus.subscribe((e) => { heard.push(e); });
    const turns = async (n: number): Promise<void> => { await until(() => sent.length >= before + n, WAIT_MS); await b.front.idle(); };
    for (const state of ['running', 'paused']) expect(b.store.updateTask(id, { state }).ok).toBe(true);
    b.bus.emit({ type: 'task.paused', taskId: id, why: 'its plan is spent', lift: `/resume ${id}` });
    await turns(1);
    lands(b, id, ['queued', 'running', 'merged']);
    await turns(2);
    // …in its own words alone: the lines it was given are no part of any turn a screen, a phone or a transcript reads.
    expect(JSON.stringify(heard)).toContain(MODEL_SAID);
    expect(JSON.stringify(heard)).not.toMatch(/handed out|not to say/u);
    expect(transcriptLines(heard.reduce(reduce, initial(MODEL)), 80, [], { look: { depth: 'truecolor', theme: 'clay' } }).map((l) => l.map((s) => s.text).join('')).join('\n')).not.toMatch(/handed out|not to say|event:/u);
    expect(sent.slice(before).map((line) => [line.includes(`handed out has stopped before its end — #${id}: paused`), line.includes(`handed out has ended — #${id}: merged`), line.includes(`task #${id} merged by Briefy`)])).toEqual([[true, false, false], [false, true, true]]);
    await b.stop();
    handsOut = false;
  });

  type Kept = Awaited<ReturnType<typeof handedOn>> & { readonly at: { readonly repo: string; readonly db: string } };
  /** A chat on full-auto that has handed out one job, on a store the next Briefy opens again. */
  const keptChat = async (): Promise<Kept> => {
    const at = { repo: await tempRepo(), db: join(await tempDir(), 'chat.db') };
    return { at, ...(await handedOn('full-auto', at)) };
  };

  /** The next Briefy on what that one kept. */
  const restarted = async ({ b, at }: Kept): ReturnType<typeof chatOn> => {
    await b.stop();
    const next = await chatOn(at.repo, MODEL, at.db);
    vi.spyOn(next.tasks, 'start').mockReturnValue(undefined);
    return next;
  };

  /** That job goes on and merges, and the one turn the model was sent since `had` is its closing one. */
  const closesOnce = async (b: Awaited<ReturnType<typeof chatOn>>, id: string, had: number): Promise<void> => {
    lands(b, id, ['queued', 'running', 'merged']);
    await until(() => sent.length > had, WAIT_MS);
    await b.front.idle();
    // It is let go once told: another task's news brings no second turn.
    b.bus.emit({ type: 'task.failed', taskId: '98', message: 'verifier: test failed' });
    await b.front.idle();
    expect(sent.slice(had).map((line) => line.includes(`handed out has ended — #${id}: merged`))).toEqual([true]);
    await b.stop();
  };

  it.each([
    ['running', []],
    ['paused, and the chat had said so', ['paused']],
  ] as const)('writes the closing words of work that was %s when Briefy restarted, once', async (_how, before) => {
    handsOut = true;
    const first = await keptChat(), { id } = first;
    expect(first.b.store.updateTask(id, { state: 'running' }).ok).toBe(true);
    for (const state of before) {
      const had = sent.length;
      expect(first.b.store.updateTask(id, { state }).ok).toBe(true);
      first.b.bus.emit({ type: 'task.paused', taskId: id, why: 'its plan is spent', lift: `/resume ${id}` });
      await until(() => sent.length > had, WAIT_MS);
      await first.b.front.idle();
    }
    const b = await restarted(first), had = sent.length;
    // Another task's news says nothing new of this one.
    b.bus.emit({ type: 'task.failed', taskId: '99', message: 'verifier: test failed' });
    await b.front.idle();
    await closesOnce(b, id, had);
    handsOut = false;
  });

  /** You stop the running job, and the chat has said so. */
  const stopsTold = async (b: Awaited<ReturnType<typeof chatOn>>, id: string): Promise<void> => {
    const had = sent.length, message = 'killed by you: stopped from the board';
    for (const patch of [{ state: 'running' }, { state: 'failed', summary: message }]) expect(b.store.updateTask(id, patch).ok).toBe(true);
    b.bus.emit({ type: 'task.failed', taskId: id, message });
    await until(() => sent.length > had, WAIT_MS);
    await b.front.idle();
  };

  /** …and you resume it. */
  const resumes = (b: Awaited<ReturnType<typeof chatOn>>, id: string): void => {
    expect(b.store.updateTask(id, { state: 'queued' }).ok).toBe(true);
    b.bus.emit({ type: 'task.resumed', taskId: id });
  };

  it('writes the closing words of work you stopped, was told of, and resumed', async () => {
    handsOut = true;
    const { b, id } = await handedOn('full-auto'), before = sent.length;
    await stopsTold(b, id);
    resumes(b, id);
    // Nothing the chat reads lands between the resume and the merge.
    lands(b, id, ['running', 'merged']);
    await until(() => sent.length >= before + 2, WAIT_MS);
    await b.front.idle();
    expect(sent.slice(before).map((line) => [line.includes(`handed out has ended — #${id}: failed`), line.includes(`handed out has ended — #${id}: merged`)])).toEqual([[true, false], [false, true]]);
    await b.stop();
    handsOut = false;
  });

  it.each(['before', 'after'] as const)('writes the closing words of work you stopped and were told of, once, where you resumed it %s Briefy restarted', async (when) => {
    handsOut = true;
    const first = await keptChat(), { id } = first;
    await stopsTold(first.b, id);
    if (when === 'before') {
      resumes(first.b, id);
      expect(first.b.store.updateTask(id, { state: 'running' }).ok).toBe(true);
    }
    const b = await restarted(first), had = sent.length;
    if (when === 'after') resumes(b, id);
    await closesOnce(b, id, had);
    handsOut = false;
  });

  /** A chat that filed one task on `dial`, and what it does with the turn a worker's question takes. */
  const asked = async (dial: 'full-auto' | 'manual', does: 'tells' | 'says'): ReturnType<typeof handedOn> => {
    handsOut = true;
    const chat = await handedOn(dial);
    answersWith = does === 'tells' ? chat.id : '';
    return chat;
  };

  it.each(['full-auto', 'manual'] as const)('puts a worker’s question to the chat that filed its task, on %s, and takes what it tells that task as the answer', async (dial) => {
    const { b, id } = await asked(dial, 'tells');
    const told: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'task.told' || e.type === 'question.asked') told.push(e.text); });
    expect(await b.front.asked({ taskId: id, question: 'split on commas or tabs?', options: ['commas', 'tabs'] })).toBe('commas');
    expect(sent.some((line) => line.includes(`#${id} asks: “split on commas or tabs?”`) && line.includes('commas | tabs'))).toBe(true);
    // It is handed to the worker that asked, never sent beside that as a message, and no card asks the person first.
    expect(told).toEqual([]);
    await b.stop();
  });

  it('has no answer where the chat tells the task none, and takes no turn for work it did not file', async () => {
    const { b, id } = await asked('full-auto', 'says');
    expect(await b.front.asked({ taskId: id, question: 'split on commas or tabs?', options: [] })).toBeNull();
    const before = sent.length;
    const typed = b.store.addTaskFrom({ kind: 'typed', ref: 't1' }, 'mine', 'implement');
    expect(await b.front.asked({ taskId: typed.ok ? typed.value : '', question: 'tabs?', options: [] })).toBeUndefined();
    expect(sent).toHaveLength(before);
    await b.stop();
  });

  // A goal's row is written as its call is answered, and announced only after: the row is what says it was filed.
  it.each([
    ['a goal of two pieces', { tasks: [{ task: 'add split' }, { task: 'use split', after: [1] }] }, undefined],
    ['nothing, its goal being none there is', { onGoal: 'g99' }, 'checked: nothing was filed: delegate was called once'],
  ] as const)('ends a turn that filed %s with what its rows say', async (_what, input, receipt) => {
    [handsOut, handing] = [true, input];
    const b = await chatOn(await tempRepo(), MODEL), said: (string | undefined)[] = [];
    vi.spyOn(b.tasks, 'start').mockReturnValue(undefined);
    b.bus.subscribe((e) => { if (e.type === 'turn.done') said.push(e.receipt); });
    sent.length = 0;
    await b.front.run('add split');
    const goals = b.store.goals();
    expect({ goals: goals.ok && goals.value.length, said }).toEqual({ goals: receipt === undefined ? 1 : 0, said: [receipt] });
    await b.stop();
    [handsOut, handing] = [false, {}];
  });
});
