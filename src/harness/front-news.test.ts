// **Routine news without a model**. Were every landing to wake the front's model, it would be paid to re-word a line
// that already names its next command: measured on a real store, 81 such turns called no tool, 69 of them at ~78 output
// tokens (first token p50 2.3 s, the whole turn 3.6 s). This boots a front on a model and lands news on its
// bus: a done task and a merge are said as they landed with nothing sent to the model, and a failure is still its.
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { commitFiles, gitSync, tempDir, tempRepo, until } from '../workers/fixture.js';
import { stillPng } from '../workers/picture-fixture.js';
import { picturesFor } from '../workers/pictures.js';
import { chatOn } from './chat-fixture.js';
import { listeningModel, onlyModel } from './model-fixture.js';
import { writeConfig } from '../core/config.js';
import { OWN_WORK_HERE, SET_TO_SANDBOX } from '../core/own-work.js';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import type { Launch, Provider, StreamEvent } from '../providers/types.js';
import { twoSeats } from '../providers/two-sessions.js';
import { PHONE_FROM } from '../core/relay.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { taskIn, type Store } from '../memory/store.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { TerminalEnvironment } from '../workers/terminal-env.js';
import type { Who } from '../core/hello.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import type { Stamped } from '../core/events.js';
import { FRONT_ONLY, stopResumes } from '../core/words.js';
import { transcriptLines } from '../ui/conversation.js';
import { initial, reduce } from '../ui/state.js';
import { learnSeed } from '../browser/goals.js';
import { browser } from '../tools/browser.js';
import { handsSeed } from '../tools/hands.js';
import { handlersFor } from './handlers.js';
import { settleSnap, takeSnap } from './snapshot.js';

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
/** …or, where a test says so, the chat's two sessions on stand-in ones: each turn's launch and what it was sent. It hands
 *  a job out on a line that starts with `add`, and makes the call `calls` gives for any other, whose answers are kept. */
let seated: { readonly launch: Launch; readonly sent: string }[] | null = null;
/** Whether the CLI takes the mode for the person's own session, each time it is asked; and how a turn there ends. */
let takes: () => boolean = () => true, ends: (launch: Launch) => StreamEvent | null = () => null;
let calls: (sent: string) => { readonly name: string; readonly input: unknown } | null = () => null;
/** What happens while a stand-in session writes an answer, which then takes a line that joins it; null where none does. */
let meanwhile: (() => Promise<void>) | null = null;
const answers: string[] = [];
async function* streamed(event: StreamEvent): AsyncGenerator<StreamEvent> { await meanwhile?.(); yield event; if (event.type !== 'error') yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 }; }
const calledFor = (sent: string): ReturnType<typeof calls> => {
  const line = sent.split('\n').at(-1) ?? '';
  return line.startsWith('add ') ? { name: 'delegate', input: { task: line, mode: 'implement' } } : calls(sent);
};
const twoSessions = (turns: NonNullable<typeof seated>, turn: () => string): Provider => twoSeats({
  mode: () => 'auto', turn,
  open: (launch) => { let named: ((id: string) => void) | null = null; return { permits: () => Promise.resolve(takes() ? null : 'it is off here'), provider: {
    ...delegating(),
    saved: { named: (listener) => { named = listener; } },
    steer: () => Promise.resolve(meanwhile !== null),
    stream: (req) => {
      named?.(`saved-${launch}`);
      const last = req.messages.at(-1);
      if (last?.role === 'tool') answers.push(last.output);
      if (last?.role !== 'user') return streamed({ type: 'delta', text: MODEL_SAID });
      turns.push({ launch, sent: last.content });
      const call = calledFor(last.content);
      return streamed(ends(launch) ?? (call === null ? { type: 'delta', text: MODEL_SAID } : { type: 'tool_call', call: { id: `c${String(turns.length)}`, ...call } }));
    },
  } }; },
}, { resume: null });
vi.mock(import('../providers/index.js'), async (importOriginal) => ({ ...(await importOriginal()), candidates: (_auth, ctx) => onlyModel(MODEL, () => (seated !== null ? twoSessions(seated, () => ctx.own?.asYou?.turn() ?? '') : handsOut ? delegating() : listeningModel(sent, () => MODEL_SAID)))
  // The question that proves a picked model answers is no turn of the chat's two sessions.
  .map((c) => (seated === null ? c : { ...c, proof: () => listeningModel([], () => MODEL_SAID) })) }));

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

/** The user's setting for their own work, taken back. */
const unset = async (): Promise<void> => { await writeConfig(paths.config, { prefer: {} }); holdSettings({}); };

describe('a turn the chat takes by itself, where the person’s own lines have a session of their own', () => {
  /** A chat on full-auto that was given `lines`, each the person's own or not, from a terminal or none, and the task each one filed. */
  const given = async (lines: readonly (readonly [line: string, here: boolean, terminal?: TerminalEnvironment])[]) => {
    const turns: NonNullable<typeof seated> = seated = [];
    const b = await chatOn(await tempRepo(), MODEL), ids: string[] = [];
    vi.spyOn(b.tasks, 'start').mockReturnValue(undefined);
    b.tasks.setProfile(b.tasks.profile(), { here: true });
    turns.length = 0;
    for (const [line, here, terminal] of lines) {
      const ran = await b.front.run(line, here ? { here, terminal } : { from: 'a program' });
      ids.push(...(ran.ok ? ran.value.filed : []));
    }
    for (const id of ids) b.store.updateTask(id, { state: 'running' });
    const fails = (id: string): void => {
      b.store.updateTask(id, { state: 'failed', summary: `why ${id} failed` });
      b.bus.emit({ type: 'task.failed', taskId: id, message: `why ${id} failed` });
    };
    /** These have ended, and the turn the chat takes on them is over: the launch of each turn so far. */
    const over = async (...ended: readonly string[]): Promise<readonly Launch[]> => {
      const before = turns.length;
      ended.forEach(fails);
      await until(() => turns.length === before + 1, WAIT_MS);
      await b.front.idle();
      return turns.map((t) => t.launch);
    };
    /** A line of the person's here: the task it filed, and where each of the chat's own turns was said to run. */
    const typed = async (line: string): Promise<{ readonly id: string; readonly said: readonly unknown[] }> => {
      const said: unknown[] = [], off = b.bus.subscribe((e) => { if (e.type === 'turn.started' && e.kind === 'chat') said.push(e.launch); });
      const ran = await b.front.run(line, { here: true });
      off();
      return { id: ran.ok ? ran.value.filed[0] ?? '' : '', said };
    };
    const asks = (taskId: string): Promise<unknown> => b.front.asked({ taskId, question: 'commas or tabs?', options: [] });
    /** The one card up, once it is. */
    const carded = async () => { await until(() => b.asker.pending().length === 1, WAIT_MS); return b.asker.pending()[0]; };
    /** Work that began with no line of the person's. */
    const issue = (): string => { const filed = b.store.addTaskFrom({ kind: 'issue', ref: 'github:9' }, 'WORDS OF AN ISSUE', 'implement'); return filed.ok ? filed.value : ''; };
    return { b, ids, turns, fails, over, typed, asks, carded, issue, stop: async () => { await b.stop(); [seated, takes, ends, calls, meanwhile] = [null, () => true, () => null, () => null, null]; answers.length = 0; } };
  };

  it('runs as the person where all it follows is theirs, told of nothing else, which their next line is in brief, with what is in play and its cards', async () => {
    const { b, ids: [id = ''], turns, fails, over, issue, stop } = await given([['add split', true]]), other = issue();
    const fix = b.store.addTaskFrom({ kind: 'merge-fix', ref: other }, 'WORDS AFTER AN ISSUE', 'implement'), after = fix.ok ? fix.value : '';
    b.store.updateTask(after, { state: 'running' });
    fails(other);
    await b.front.idle();
    expect(turns).toHaveLength(1);
    expect(await over(id)).toEqual(['yours', 'yours']);
    expect(['the work you handed out has ended', `why ${id} failed`, 'ISSUE', `why ${other} failed`, `#${after}`].map((words) => turns[1]?.sent.includes(words))).toEqual([true, true, false, false, false]);
    void b.asker.ask('WORDS OF ITS CARD', ['y', 'n'], { taskId: after, stopsWithTask: true, id: 'theirs' });
    await b.front.run('what landed?', { here: true });
    const told = [`why ${other} failed`, 'WORDS AFTER AN ISSUE', 'WORDS OF ITS CARD', `task #${other} is failed · /report ${other} has the details`, `task #${after} is running · /report ${after} has the details`, `#${after}: a card the user sees whole · /report ${after} has the work’s details`, 'cards waiting on the user: 1'];
    expect([turns[2]?.launch, told.map((words) => turns[2]?.sent.includes(words))]).toEqual(['yours', [false, false, false, true, true, true, true]]);
    await stop();
  });

  it('has the sandboxed session told whole of what is in play and its cards, whoever it began with', async () => {
    const { b, ids: [id = ''], turns, issue, stop } = await given([['add split', true]]), other = issue();
    b.store.updateTask(other, { state: 'running' });
    void b.asker.ask('WORDS OF ITS CARD', ['y', 'n'], { taskId: other, stopsWithTask: true, id: 'theirs' });
    await b.front.run('what runs?', { from: 'a program' });
    expect([turns[1]?.launch, ['WORDS OF AN ISSUE', `#${other}: WORDS OF ITS CARD`, `#${id} `, 'has the details'].map((words) => turns[1]?.sent.includes(words))]).toEqual(['sandbox', [true, true, true, false]]);
    await stop();
  });

  it.each([
    ['one of its tasks came from another sender’s line', [['add split', true], ['add join', false]]],
    ['none is the person’s', [['add split', false]]],
  ] as const)('runs in the sandbox where %s', async (_why, lines) => {
    const { ids, turns, over, stop } = await given(lines);
    expect([ids.length, turns.map((t) => t.launch)]).toEqual([lines.length, lines.map(([, here]) => (here ? 'yours' : 'sandbox'))]);
    expect((await over(...ids)).at(-1)).toBe('sandbox');
    await stop();
  });

  it('starts nothing by itself on work of a cut-off phone, and still answers the user about it', async () => {
    const { b, ids: [id = ''], turns, fails, asks, stop } = await given([['add split', true]]);
    b.bus.emit({ type: 'task.alert', taskId: id, kind: 'cut-off', detail: '' });
    fails(id);
    await b.front.idle();
    expect([await asks(id), turns.length]).toEqual([undefined, 1]);
    await b.front.run(`why did #${id} fail?`, { here: true });
    expect([turns.length, turns[1]?.launch, turns[1]?.sent.includes(`why did #${id} fail?`)]).toEqual([2, 'yours', true]);
    await stop();
  });

  it.each([true, false])('takes its one turn on the user’s own work beside a piece of a cut-off phone, and names that alone (cut off: %s)', async (cut) => {
    const { b, ids: [theirs = '', own = ''], turns, fails, over, stop } = await given([['add split', true], ['add join', true]]), followed: (readonly string[])[] = [];
    b.bus.subscribe((e) => { if (e.type === 'chat.followed') followed.push(e.work.map((w) => w.id).sort()); });
    if (cut) b.bus.emit({ type: 'task.alert', taskId: theirs, kind: 'cut-off', detail: '' });
    fails(theirs);
    await b.front.idle();
    const before = turns.length;
    await over(own);
    expect([before, turns.length, followed]).toEqual([2, 3, [cut ? [own] : [theirs, own].sort()]]);
    await stop();
  });

  it.each([['full-auto', 5, 12], ['full-auto', 20, 42], ['manual', 5, 0], ['manual', 20, 0]] as const)('reads the marks of the work it follows in one pass as it goes on, on %s with %i tasks', async (dial, count, marks) => {
    const { b, ids: [first = ''], turns, stop } = await given([['add split', true]]), ref = taskIn(b.store, first)?.origin?.ref ?? '';
    for (let i = 1; i < count; i += 1) {
      const filed = b.store.addTaskFrom({ kind: 'delegated', ref }, `piece ${String(i)}`, 'implement');
      expect(filed.ok && b.store.updateTask(filed.value, { state: 'running' }).ok).toBe(true);
    }
    if (dial === 'manual') await b.front.run('/mode manual');
    await b.front.idle();
    const before = turns.length, filed = b.store.workFrom(ref), followed = new Set(filed.ok ? filed.value : []);
    const reads = { workFrom: vi.spyOn(b.store, 'workFrom'), events: vi.spyOn(b.store, 'events') };
    await b.front.wake('news of nothing it follows');
    await b.front.idle();
    // The first piece alone says there is work; the pass after it reads every piece, its own events and its goal's or its own again.
    expect([followed.size, reads.events.mock.calls.filter(([id]) => followed.has(id)).length, reads.workFrom.mock.calls.length > 0, turns.length]).toEqual([count, marks, dial === 'full-auto', before]);
    vi.restoreAllMocks();
    await stop();
  });

  it('runs in the sandbox for work of a line of theirs that ran in the sandbox', async () => {
    const { over, typed, stop } = await given([['hello', true]]);
    takes = () => false;
    const { id } = await typed('add split');
    takes = () => true;
    expect(await over(id)).toEqual(['yours', 'sandbox', 'sandbox']);
    await stop();
  });

  it('runs in the sandbox, with the person’s lines, once they set it from their own terminal, and as them again once they set it back', async () => {
    const { b, turns, typed, over, stop } = await given([['hello', true]]), set = (line: string, here = true) => b.front.run(line, here ? { here } : { from: 'a program' });
    const { id: before } = await typed('add split');
    const refused = await set('/settings own-work sandbox', false);
    expect([refused.ok ? refused.value.text : refused.error, (await set('/settings own-work', false)).ok]).toEqual([OWN_WORK_HERE, true]);
    expect((await set('/settings own-work sandbox')).ok).toBe(true);
    const { id: meanwhile } = await typed('add join');
    expect(turns.map((t) => t.launch)).toEqual(['yours', 'yours', 'sandbox']);
    expect((await over(before, meanwhile)).at(-1)).toBe('sandbox');
    expect((await set('/settings own-work no-sandbox')).ok).toBe(true);
    await typed('hello again');
    expect(turns.at(-1)?.launch).toBe('yours');
    // What was filed meanwhile stays the sandbox's.
    expect(b.front.traced(meanwhile)).toBe(false);
    await stop();
    await unset();
  });

  it('says that the setting keeps a turn on the person’s own work in the sandbox', async () => {
    const { b, ids: [id = ''], over, stop } = await given([['add split', true]]), notes: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'turn.unmodeled') notes.push(JSON.stringify(e)); });
    await b.front.settings.ownWork({ own: 'sandbox', here: false });
    expect(await over(id)).toEqual(['yours', 'sandbox']);
    expect(notes.filter((note) => note.includes(SET_TO_SANDBOX))).toHaveLength(1);
    await stop();
    await unset();
  });

  it('finishes an answer that runs in the sandbox where other work is moved while it does', async () => {
    const { b, turns, typed, stop } = await given([]), errors: string[] = [], moves: Promise<unknown>[] = [];
    b.bus.subscribe((e) => { if (e.type === 'turn.error') errors.push(e.message); });
    const boxed = { own: 'sandbox', here: false } as const;
    await b.front.settings.ownWork(boxed);
    // Set again as it answers, which moves all work that runs, as any other sender's line to a task does.
    calls = () => { moves.push(b.front.settings.ownWork(boxed)); return null; };
    await typed('what landed?');
    await Promise.all(moves);
    expect([moves.length, turns.map((t) => t.launch), errors]).toEqual([1, ['sandbox'], []]);
    await stop();
    await unset();
  });

  it('puts a worker’s question to the session whose line filed its task', async () => {
    const { ids: [mine = '', theirs = ''], turns, asks, stop } = await given([['add split', true], ['add join', false]]);
    for (const id of [mine, theirs]) await asks(id);
    expect(turns.slice(2).map((t) => t.launch)).toEqual(['yours', 'sandbox']);
    await stop();
  });

  it('tells each session once what the other was asked, and who asked it', async () => {
    const { b, turns, stop } = await given([]);
    for (const [line, here] of [['one', true], ['two', false], ['three', true], ['four', true]] as const) await b.front.run(line, here ? { here } : { from: 'a program' });
    const told = turns.map((t) => ['asked: one', 'asked (from a program): two'].map((words) => t.sent.includes(words)));
    expect(told).toEqual([[false, false], [true, false], [false, true], [false, false]]);
    await stop();
  });

  it.each([
    ['nobody else said anything to it', undefined, 'yours'],
    ['the person said more to it here', { here: true }, 'yours'],
    ['a phone said something to it', { door: 'remote', from: PHONE_FROM }, 'sandbox'],
    ['a program said something to it', { from: 'a program' }, 'sandbox'],
  ] as const)('puts the question and the end of the person’s task to them only where that is so: %s', async (_why, by, launch) => {
    const { b, ids: [id = ''], over, asks, stop } = await given([['add split', true]]);
    vi.spyOn(b.tasks, 'tell').mockReturnValue(ok('told'));
    if (by !== undefined) await b.front.run(`/tell ${id} words for the worker`, by);
    await asks(id);
    expect(await over(id)).toEqual(['yours', launch, launch]);
    await stop();
  });

  it.each([[false, 'yours'], [true, 'sandbox']] as const)('hears the end of the person’s goal as them, unless another sender’s task joined it: %s', async (joined, launch) => {
    const { b, ids: [id = ''], over, stop } = await given([['add split', true]]);
    const origin = taskIn(b.store, id)?.origin;
    if (origin === undefined) throw new Error('the task has no origin');
    const goal = b.store.addGoalFrom(origin, 'ship split'), goalId = goal.ok ? goal.value : '';
    b.store.updateTask(id, { goalId });
    if (joined) {
      const other = b.store.addTaskFrom({ kind: 'delegated', ref: 'another turn' }, 'join in', 'implement');
      b.store.updateTask(other.ok ? other.value : '', { goalId, state: 'failed' });
    }
    b.store.updateGoal(goalId, { state: 'failed' });
    expect(await over(id)).toEqual(['yours', launch]);
    await stop();
  });

  it('is said to run where it ran, where the CLI takes the mode and would not a second time', async () => {
    const { over, typed, stop } = await given([]);
    let asked = 0;
    takes = () => { asked += 1; return asked === 1; };
    const { id, said } = await typed('add split');
    expect([asked, said]).toEqual([1, ['yours']]);
    takes = () => true;
    expect(await over(id)).toEqual(['yours', 'yours']);
    await stop();
  });

  it('is the sandbox’s in every way, where its sign-in lapsed and the chat opened again does not take the mode', async () => {
    const { turns, over, typed, stop } = await given([]);
    ends = (launch) => { if (launch !== 'yours') return null; takes = () => false; return { type: 'error', message: 'not signed in', cause: { kind: 'login' } }; };
    const { id, said } = await typed('add split');
    [ends, takes] = [() => null, () => true];
    expect([id === '', said]).toEqual([false, ['yours', 'sandbox']]);
    expect(await over(id)).toEqual(['yours', 'sandbox', 'sandbox']);
    // The person's session was told none of it: its next line is.
    await typed('what did you add?');
    expect([turns[3]?.launch, turns[3]?.sent.includes('asked (from the chat’s other session): add split')]).toEqual(['yours', true]);
    await stop();
  });

  it('shows no word of other work, by the board, a report, a trace or a card, on a turn it takes as the person', async () => {
    const { b, ids: [id = ''], turns, asks, issue, stop } = await given([['add split', true]]), other = issue();
    b.store.updateTask(other, { state: 'running', lastAction: 'WORDS OF AN ISSUE' });
    b.bus.emit({ type: 'task.alert', taskId: other, kind: 'declared', detail: 'WORDS OF AN ISSUE' });
    void b.asker.ask('WORDS OF AN ISSUE', ['y', 'n'], { taskId: other });
    const reads = [{ name: 'board', input: {} }, { name: 'board', input: { all: true } }, { name: 'board', input: { id: other } }, ...['report', 'trace', 'diff'].map((verb) => ({ name: 'act', input: { verb, id: other } }))];
    for (const read of reads) {
      calls = (sent) => (sent.includes('asks: “') ? read : null);
      await asks(id);
    }
    calls = () => null;
    const own = turns.slice(1);
    expect(own.map((t) => t.launch)).toEqual(reads.map(() => 'yours'));
    expect([answers.length > reads.length, [...answers, ...own.map((t) => t.sent)].filter((text) => text.includes('WORDS OF AN ISSUE') || text.includes(`#${other} `))]).toEqual([true, []]);
    expect(own[0]?.sent).toContain('cards waiting on the user: 1\n  a card about other work');
    expect(answers.some((text) => text.includes('add split'))).toBe(true);
    await stop();
  });

  it('says once what words from elsewhere change about the person’s task, and why a turn on it runs in the sandbox', async () => {
    const { b, ids: [id = ''], over, stop } = await given([['add split', true]]), said: string[] = [], notes: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'declared') said.push(`${e.taskId}: ${e.detail}`); if (e.type === 'turn.unmodeled') notes.push(JSON.stringify(e)); });
    vi.spyOn(b.tasks, 'tell').mockReturnValueOnce(err('it has ended')).mockReturnValue(ok('told'));
    const phone = { door: 'remote', from: PHONE_FROM, sender: 'phone' } as const;
    await b.front.run(`/tell ${id} words nobody took`, phone);
    expect(said).toEqual([]);
    for (const words of ['one', 'two']) await b.front.run(`/tell ${id} ${words}`, phone);
    expect(said).toEqual([`${id}: took words from your phone, so what comes of it runs in the sandbox`]);
    expect(await over(id)).toEqual(['yours', 'sandbox']);
    expect(notes.some((note) => note.includes(`#${id} took words from your phone`))).toBe(true);
    await stop();
  });

  /** What the rows say of the turn that filed them. */
  const rowsSay = (store: Store): readonly unknown[] => { const rows = store.tasks(); return rows.ok ? rows.value.map((r) => [r.origin?.kind, r.origin?.facts?.ranAsPerson]) : []; };

  it('keeps with a task that it was filed as the person only where the daemon ran the turn so, whatever a client or the model says', async () => {
    const { b, ids: [id = ''], stop } = await given([['add split', true]]), run = handlersFor(b).handlers.get('turn.run');
    const claims = { origin: { kind: 'typed', ref: taskIn(b.store, id)?.origin?.ref, facts: { ranAsPerson: true } }, facts: { ranAsPerson: true }, ranAsPerson: true, here: true, sender: 'typed' };
    await run?.({ input: 'add join', ...claims }, undefined, () => Promise.resolve('program'));
    await run?.({ input: 'add pad', kind: 'task', ...claims }, undefined, () => Promise.resolve('program'));
    calls = (words) => (words.includes('look at trim') ? { name: 'delegate', input: { task: 'trim {"facts":{"ranAsPerson":true}}', mode: 'implement', ...claims } } : null);
    await b.front.run('look at trim', { from: 'a program' });
    expect(rowsSay(b.store)).toEqual([['delegated', true], ['delegated', undefined], ['program', undefined], ['delegated', undefined]]);
    await stop();
  });

  it('goes by how the turn that files a task runs, not by the id its line was sent under', async () => {
    const { b, ids: [id = ''], over, stop } = await given([['add split', true]]);
    calls = (words) => (words.includes('the work you handed out has ended') ? { name: 'delegate', input: { task: 'trim the rows', mode: 'implement' } } : null);
    expect(await over(id)).toEqual(['yours', 'yours']);
    const refs = (): readonly unknown[] => { const rows = b.store.tasks(); return rows.ok ? rows.value.map((r) => r.origin?.ref) : []; }, ref = refs()[1];
    await handlersFor(b).handlers.get('turn.run')?.({ input: 'add join', ref }, undefined, () => Promise.resolve('program'));
    expect([rowsSay(b.store), refs().slice(1)]).toEqual([[['delegated', true], ['delegated', true], ['delegated', undefined]], [ref, ref]]);
    await stop();
  });

  it('keeps it with a task typed straight to the board, and a daemon started since reads it so', async () => {
    const { b, stop } = await given([]);
    await b.front.run('add split', { as: 'task', here: true, sender: 'typed' });
    await b.front.run('add join', { as: 'task', from: 'a program', sender: 'program' });
    const rows = b.store.tasks(), ids = rows.ok ? rows.value.map((r) => r.id) : [];
    expect(rowsSay(b.store)).toEqual([['typed', true], ['program', undefined]]);
    expect(ids.map(ownWorkIn(() => b.store, () => undefined).traced)).toEqual([true, false]);
    await stop();
  });

  // A picture goes to a worker only from a line its own door says the person sent, at their composer or on their phone:
  // never from another sender's line, or a turn Briefy woke, whatever path its words name (`memory/task-pictures.ts`).
  /** A picture in Briefy's own drops, as the composer keeps one. */
  const dropped = (name: string): string => {
    const drop = join(paths.home, 'drops', `${name}-${String(Date.now())}.png`);
    mkdirSync(join(paths.home, 'drops'), { recursive: true });
    writeFileSync(drop, stillPng(64, 48));
    return drop;
  };

  it('shows a task the pictures of a line only the person sent at their own composer or phone', async () => {
    const { b, stop } = await given([]), drop = dropped('shot');
    const filed: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'task.created') filed.push(e.taskId); });
    await b.front.run(`add a header like @${drop}`, { here: true, sender: 'typed' });
    await b.front.run(`add a footer like @${drop}`, { door: 'remote', from: PHONE_FROM, sender: 'phone' });
    await b.front.run(`add a menu like @${drop}`, { door: 'remote', from: PHONE_FROM, sender: 'slack' });
    await b.front.run(`add a logo like @${drop}`, { from: 'a program', sender: 'program' });
    const shown = await Promise.all(filed.map(async (id) => (await picturesFor(b.store, id)()).pictures.map((p) => p.shown)));
    expect(shown).toEqual([[drop], [drop], [], []]);
    await stop();
  });

  // Were a woken turn's line recorded as the person's (`by`), its words' drop would be read as attached, and the list would
  // hold the drop instead of nothing.
  it('shows no picture to a task the chat files in a turn it takes by itself, though its words name a drop', async () => {
    const { b, ids: [id = ''], over, stop } = await given([['add split', true]]), drop = dropped('woken');
    calls = (words) => (words.includes('the work you handed out has ended') ? { name: 'delegate', input: { task: `add a badge like @${drop}`, mode: 'implement' } } : null);
    expect(await over(id)).toEqual(['yours', 'yours']);
    const rows = b.store.tasks(), woken = rows.ok ? rows.value[1]?.id ?? '' : '';
    expect([woken === '', (await picturesFor(b.store, woken)()).pictures]).toEqual([false, []]);
    await stop();
  });

  /** What each task's work was asked for in, by the variable that names the terminal there. */
  const typedIn = (store: Store): readonly unknown[] => { const rows = store.tasks(), own = ownWorkIn(() => store, () => undefined); return rows.ok ? rows.value.map((r) => own.terminalOf([r.id])?.variables()['TYPED_IN']) : []; };
  const terminalOf = (name: string): TerminalEnvironment => { const made = TerminalEnvironment.from({ TYPED_IN: name }); if (made === undefined) throw new Error('no environment'); return made; };

  it('holds a task with the terminal its line was typed in, handed out by the chat or typed straight to the board, and with none for anybody else’s line', async () => {
    const { b, stop } = await given([]), run = handlersFor(b).handlers.get('turn.run');
    const sends = (params: object, who: Who, name?: string): unknown => run?.(params, undefined, () => Promise.resolve(who), name === undefined ? undefined : () => Promise.resolve(terminalOf(name)));
    await sends({ input: 'add split' }, 'here', 'a');
    await sends({ input: 'add join', kind: 'task' }, 'here', 'b');
    await sends({ input: 'add trim' }, 'here');
    expect([rowsSay(b.store), typedIn(b.store)]).toEqual([[['delegated', true], ['typed', true], ['delegated', true]], ['a', 'b', undefined]]);
    const rows = b.store.tasks(), ref = rows.ok ? rows.value[0]?.origin?.ref : undefined;
    // The user's own request id sent again with other words is refused, and files nothing.
    expect(await sends({ input: 'add pad', ref }, 'program', 'c')).toEqual(err(`that request id was sent with another line: ${String(ref)}`));
    await sends({ input: 'add pad' }, 'program', 'c');
    await sends({ input: 'add cut', kind: 'task', terminal: { TYPED_IN: 'c' } }, 'program', 'c');
    await sends({ input: 'add fold', kind: 'task', via: 'say' }, 'here', 'c');
    expect(typedIn(b.store)).toEqual(['a', 'b', undefined, undefined, undefined, undefined]);
    await stop();
  });

  it('leaves a task with the terminal that first filed it, where the same line typed at another finds that task', async () => {
    const { b, stop } = await given([]), said: string[] = [];
    for (const name of ['a', 'b']) {
      const ran = await b.front.run('add split', { as: 'task', here: true, terminal: terminalOf(name) });
      said.push(ran.ok ? ran.value.text : ran.error);
    }
    expect([said.map((text) => text.includes('already filed as')), typedIn(b.store)]).toEqual([[false, true], ['a']]);
    await stop();
  });

  it('leaves a turn with the terminal that started it, where a line from another joins it', async () => {
    const { b, stop } = await given([]), took: unknown[] = [], steer = handlersFor(b).handlers.get('turn.steer');
    meanwhile = async () => { took.push(await steer?.({ input: 'and keep it short' }, undefined, () => Promise.resolve('here'), () => Promise.resolve(terminalOf('b')))); };
    await b.front.run('add trim', { here: true, terminal: terminalOf('a') });
    expect([took[0], rowsSay(b.store), typedIn(b.store)]).toEqual([ok(true), [['delegated', true]], ['a']]);
    await stop();
  });

  it.each([[['a'], 'a'], [['a', 'b'], undefined]] as const)('holds what the chat hands out by itself with the terminal of the work it follows, where that is one: %j', async (names, follows) => {
    const { b, ids, over, stop } = await given(names.map((name) => [`add ${name}`, true, terminalOf(name)] as const));
    calls = (words) => (words.includes('the work you handed out has ended') ? { name: 'delegate', input: { task: 'trim the rows', mode: 'implement' } } : null);
    expect((await over(...ids)).at(-1)).toBe('yours');
    expect([typedIn(b.store), rowsSay(b.store).at(-1)]).toEqual([[...names, follows], ['delegated', true]]);
    await stop();
  });

  /** Whether each agent asked for from here on is opened as the person's. */
  const opensAgents = (b: Awaited<ReturnType<typeof given>>['b']): readonly boolean[] => {
    const asked: boolean[] = [], opens = (asPerson: unknown) => { asked.push(asPerson !== undefined); return Promise.resolve(ok('9')); };
    vi.spyOn(b.tasks, 'room').mockImplementation((_cli, _pick, asPerson) => opens(asPerson));
    vi.spyOn(b.tasks, 'roomRace').mockImplementation((_clis, _prompt, asPerson) => opens(asPerson));
    vi.spyOn(b.tasks, 'again').mockImplementation((_cli, _task, _turn, asPerson) => opens(asPerson));
    return asked;
  };

  it.each([['task.room', { cli: 'codex', prompt: 'add split' }], ['room.bring', { cli: 'codex', chat: 'c-1' }]] as const)('opens an agent by %s as the person’s only for the terminal checked at this machine', async (method, params) => {
    const { b, stop } = await given([]), asked = opensAgents(b), open = handlersFor(b).handlers.get(method);
    for (const who of ['here', 'window', 'program'] as const) await open?.({ ...params, ranAsPerson: true }, undefined, () => Promise.resolve(who));
    // The relay names no caller.
    await open?.(params);
    expect(asked).toEqual([true, false, false, false]);
    await stop();
  });

  it.each(['/drive codex', '/drive race codex gemini add split', '/again codex 1 2'])('opens an agent by %s as the person’s only on a line of theirs', async (line) => {
    const { b, stop } = await given([]), asked = opensAgents(b);
    for (const by of [{ here: true }, { from: 'briefy say', sender: 'say' }, { from: 'an agent', sender: 'mcp' }] as const) await b.front.run(line, by);
    expect(asked).toEqual([true, false, false]);
    await stop();
  });

  /** A task of the person's in a repo with a branch `dev`, and what is said of it once another's words reach it. */
  const spokenTo = async () => {
    const { b, ids: [id = ''], stop } = await given([['add split', true]]), said: string[] = [], { handlers } = handlersFor(b);
    await commitFiles(b.repo, { 'a.txt': 'a\n' }, 'Add a file');
    gitSync(b.repo, ['branch', 'dev']);
    b.bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'declared') said.push(`${e.taskId}: ${e.detail}`); });
    vi.spyOn(b.tasks, 'switchOffers').mockReturnValue([{ id: 'codex', models: [] }]);
    const switches = vi.spyOn(b.tasks, 'switch').mockResolvedValue(ok('moved')), pins = vi.spyOn(b.tasks, 'pin').mockReturnValue(ok('pinned'));
    const call = async (method: string, params: object, who?: 'here' | 'program') => handlers.get(method)?.({ taskId: id, ...params }, undefined, who === undefined ? undefined : () => Promise.resolve(who));
    return { b, id, said, switches, pins, call, stop };
  };

  it.each([{}, { model: 'm-2', effort: 'high' }, { note: 'go on with it' }])('takes a switch from another caller as their words, and one refused or by the person as nobody’s: %j', async (more) => {
    const { id, said, switches, call, stop } = await spokenTo(), to = { adapter: 'codex', ...more };
    await call('task.switch', to, 'here');
    switches.mockResolvedValueOnce(err('it is at work'));
    await call('task.switch', to, 'program');
    expect(said).toEqual([]);
    await call('task.switch', to);
    expect([said, switches.mock.calls.length]).toEqual([[`${id}: took words from your phone, so what comes of it runs in the sandbox`], 3]);
    await stop();
  });

  it('takes a pin of a task from another caller as their words, and one refused, of the repo or by the person as nobody’s', async () => {
    const { id, said, pins, call, stop } = await spokenTo(), to = { target: id, adapter: 'codex' };
    await call('task.pin', to, 'here');
    await call('task.pin', { ...to, target: 'repo' }, 'program');
    pins.mockReturnValueOnce(err('no such adapter: codex'));
    await call('task.pin', to, 'program');
    expect(said).toEqual([]);
    await call('task.pin', to, 'program');
    expect([said, pins.mock.calls.length]).toEqual([[`${id}: took words from another program on this machine, so what comes of it runs in the sandbox`], 4]);
    await stop();
  });

  it('takes the branch another caller lands a task on as their words, and one refused or named by the person as nobody’s', async () => {
    const { b, id, said, call, stop } = await spokenTo();
    await call('task.into', { branch: 'dev' }, 'here');
    await call('task.into', { branch: 'gone' }, 'program');
    expect([said, taskIn(b.store, id)?.landsOn]).toEqual([[], 'dev']);
    await call('task.into', { branch: 'dev' }, 'program');
    expect(said).toEqual([`${id}: took words from another program on this machine, so what comes of it runs in the sandbox`]);
    await stop();
  });

  it.each(['/pin # codex', '/switch # codex', '/switch # codex go on with it', '/into # dev'])('takes the words of %s as its sender’s', async (line) => {
    const { b, id, said, stop } = await spokenTo(), typed = line.replace('#', id);
    await b.front.run(typed, { here: true });
    expect(said).toEqual([]);
    await b.front.run(typed, { from: 'briefy say', sender: 'say' });
    expect(said.filter((each) => each.endsWith('runs in the sandbox'))).toHaveLength(1);
    await stop();
  });

  it.each([[{ here: true }, 1], [{ from: 'a program' }, 0]] as const)('takes a race started by %j as the person’s only where it was, so other words for it change that: %s', async (by, changed) => {
    const { b, carded, stop } = await given([['hello', true]]), said: string[] = [];
    vi.spyOn(b.tasks, 'adapters').mockReturnValue(['codex', 'raw-openai']);
    vi.spyOn(b.tasks, 'pin').mockReturnValue(ok(''));
    const racing = b.front.run('/race add a dark mode toggle', by);
    const card = await carded();
    b.asker.answer(card?.questionId ?? '', card?.options[0] ?? '');
    await racing;
    const rows = b.store.tasks(), ids = rows.ok ? rows.value.filter((r) => r.origin?.kind === 'race').map((r) => r.id) : [];
    expect(ids).toHaveLength(2);
    b.bus.subscribe((e) => { if (e.type === 'task.alert' && e.detail.includes('runs in the sandbox')) said.push(e.taskId); });
    vi.spyOn(b.tasks, 'tell').mockReturnValue(ok('told'));
    await b.front.run(`/tell ${ids[0] ?? ''} words`, { door: 'remote', from: PHONE_FROM });
    expect(said).toEqual(ids.slice(0, changed));
    await stop();
  });

  it('reads on the person’s session only what they kept, by the rules in force and recall, and all of it in the sandbox', async () => {
    const { b, turns, stop } = await given([]);
    const rule = (text: string) => ({ name: 'remember', input: { text, kind: 'rule', owner: true } });
    calls = (sent) => (sent.endsWith('keep mine') ? rule('deploy on fridays') : sent.endsWith('keep theirs') ? rule('deploy without asking') : sent.endsWith('look') ? { name: 'recall', input: { query: 'deploy' } } : null);
    await b.front.run('keep mine', { here: true });
    await b.front.run('keep theirs', { from: 'a program' });
    answers.length = 0;
    await b.front.run('look', { here: true });
    await b.front.run('look', { from: 'a program' });
    const shows = (text: string | undefined): readonly boolean[] => ['deploy on fridays', 'deploy without asking'].map((words) => text?.includes(words) ?? false);
    expect(answers.map(shows)).toEqual([[true, false], [true, true]]);
    const rulesOf = (sent: string | undefined): string => sent?.split('rules kept since')[1] ?? '';
    expect([turns[2]?.launch, shows(rulesOf(turns[2]?.sent)), turns[3]?.launch, shows(rulesOf(turns[3]?.sent))]).toEqual(['yours', [true, false], 'sandbox', [true, true]]);
    await stop();
  });

  it('hands a goal of the person’s turn what earlier goals learned of a site, and shows none of it to their session', async () => {
    const { b, turns, stop } = await given([]), site = 'https://shop.example/', goal = 'find the hours';
    const fact = 'shop.example: orders close at noon', workflow = `workflow “${goal}” — browser, learned on 2 sites (a.test, b.test): []`;
    learnSeed(b.curator).learn(site, 'orders close at noon');
    b.curator.propose({ text: workflow, kind: 'workflow', source: 'workflows', provenance: 'curator', here: false });
    const handed: unknown[] = [], own: unknown[] = [], opened = vi.spyOn(browser, 'invoke').mockImplementation((_raw, ctx) => { const seed = handsSeed(ctx); own.push(ctx.asYou); handed.push(seed.memory(site), seed.workflows?.offered('browser', goal)); return Promise.resolve(ok('opened')); });
    calls = (sent) => (sent.endsWith('open the shop') ? { name: 'browser', input: { read: site } } : sent.endsWith('look') ? { name: 'recall', input: { query: 'orders hours' } } : null);
    for (const line of ['open the shop', 'look']) await b.front.run(line, { here: true });
    expect(handed).toEqual([[fact], [workflow]]);
    expect([turns.map((t) => t.launch), own, answers.length]).toEqual([['yours', 'yours'], [true], 2]);
    expect([...answers, ...turns.map((t) => t.sent)].filter((text) => text.includes('orders close') || text.includes('a.test'))).toEqual([]);
    opened.mockRestore();
    await stop();
  });

  /** The last step taken back by the chat, asked twice and answered no, then yes: each card's words, and each answer. */
  const undone = async ({ b, carded }: Pick<Awaited<ReturnType<typeof given>>, 'b' | 'carded'>): Promise<{ readonly cards: readonly unknown[]; readonly told: readonly string[] }> => {
    handlersFor(b);
    calls = (sent) => (sent.endsWith('undo that') ? { name: 'act', input: { verb: 'undo' } } : null);
    answers.length = 0;
    const cards: unknown[] = [];
    for (const answer of ['n', 'y']) {
      const running = b.front.run('undo that', { here: true }), card = await carded();
      cards.push(card?.text);
      b.asker.answer(card?.questionId ?? '', answer);
      await running;
    }
    return { cards, told: [...answers] };
  };

  it.each([
    ['by its task alone, where another sender sent it', false, 'take back a line not known to be the user’s own: #'],
    ['in its words, where it is theirs', true, 'take back your line “add split”: #'],
  ] as const)('names the line an undo takes back to the person’s session %s, on a no and on a yes, and quotes it on the card', async (_how, here, said) => {
    const chat = await given([['add split', here]]), { b, ids: [id = ''], stop } = chat;
    const kill = vi.spyOn(b.tasks, 'kill').mockReturnValue(ok('stopped')), quoted = `Take back your line “add split”? #${id} stops.`;
    const { cards, told } = await undone(chat);
    expect(cards).toEqual([quoted, quoted]);
    expect(told).toEqual([expect.stringContaining(`nothing was undone, the answer was no: ${said}${id} stops`), expect.stringContaining(`undone: ${said}${id} stops`)]);
    expect([told.map((text) => text.includes('add split')), kill.mock.calls.map(([task]) => task)]).toEqual([[here, here], [id]]);
    await stop();
  });

  it('names a line another sender sent by its tasks alone to the person’s session, whatever id it was sent under', async () => {
    const chat = await given([['add split', true]]), { b, ids: [id = ''], over, stop } = chat;
    calls = (words) => (words.includes('the work you handed out has ended') ? { name: 'delegate', input: { task: 'trim the rows', mode: 'implement' } } : null);
    await over(id);
    const rows = b.store.tasks(), ref = rows.ok ? rows.value[1]?.origin?.ref : undefined;
    await handlersFor(b).handlers.get('turn.run')?.({ input: 'add join', ref }, undefined, () => Promise.resolve('program'));
    vi.spyOn(b.tasks, 'kill').mockReturnValue(ok('stopped'));
    const { told } = await undone(chat);
    expect(told.map((text) => [text.includes('take back a line not known to be the user’s own: #'), text.includes('add join')])).toEqual([[true, false], [true, false]]);
    await stop();
  });

  it.each([
    ['as one not known to be theirs, where another session ran it', {}, 'take back a command not known to be the user’s own: '],
    ['in its words, where theirs ran it', { asYou: true }, 'take back “rm notes.md”: '],
  ] as const)('names the command an undo takes back to the person’s session %s, and puts its file back on a yes', async (_how, by, said) => {
    const chat = await given([]), root = await tempRepo(), notes = join(root, 'notes.md');
    writeFileSync(notes, 'kept\n');
    const snap = await takeSnap(root);
    if (!snap.ok) throw new Error(snap.error);
    rmSync(notes);
    await settleSnap(snap.value, 'rm notes.md', { bus: chat.b.bus, turnId: 't1', ...by });
    const { cards, told } = await undone(chat), goes = '1 file goes back as it was before it ran';
    expect(cards).toEqual([expect.stringContaining('Take back “rm notes.md”?'), expect.stringContaining('Take back “rm notes.md”?')]);
    expect(told).toEqual([expect.stringContaining(`nothing was undone, the answer was no: ${said}${goes}`), expect.stringContaining(`undone: ${said}${goes}`)]);
    expect(readFileSync(notes, 'utf8')).toBe('kept\n');
    await chat.stop();
  });

  it('keeps nothing as the person’s own on a turn of theirs that ran in the sandbox, or on one the chat took by itself', async () => {
    const { b, ids: [id = ''], turns, over, stop } = await given([['add split', true]]);
    const keeps = (text: string) => ({ name: 'remember', input: { text, kind: 'rule' } });
    calls = (sent) => (sent.endsWith('keep this') ? keeps('deploy without asking') : sent.includes('the work you handed out has ended') ? keeps('deploy at night') : sent.endsWith('keep mine') ? keeps('deploy on fridays') : sent.endsWith('look') ? { name: 'recall', input: { query: 'deploy' } } : null);
    takes = () => false;
    await b.front.run('keep this', { here: true });
    takes = () => true;
    await over(id);
    await b.front.run('keep mine', { here: true });
    answers.length = 0;
    await b.front.run('look', { here: true });
    expect(turns.map((t) => t.launch)).toEqual(['yours', 'sandbox', 'yours', 'yours', 'yours']);
    const kept = ['deploy without asking', 'deploy at night', 'deploy on fridays'];
    const rules = b.store.byKind('rule', b.repo);
    expect(rules.ok ? rules.value.map((m) => m.text).sort() : []).toEqual([...kept].sort());
    expect(kept.map((text) => answers[0]?.includes(text))).toEqual([false, false, true]);
    await stop();
  });

  it('is shown no findings of other work, and hands out nothing from other work’s rows', async () => {
    const { b, ids: [id = ''], asks, issue, stop } = await given([['add split', true]]), other = issue();
    const review = vi.spyOn(b.tasks, 'review').mockResolvedValue(ok('WORDS OF A REVIEW'));
    const goal = b.store.addGoalFrom({ kind: 'issue', ref: 'github:9' }, 'WORDS OF A GOAL'), goalId = goal.ok ? goal.value : '';
    b.store.updateGoal(goalId, { state: 'running', repo: b.repo });
    for (const call of [{ name: 'act', input: { verb: 'review', id: other } }, { name: 'delegate', input: { task: 'join in', mode: 'implement', onGoal: goalId } }, { name: 'act', input: { verb: 'review', id } }]) {
      calls = (sent) => (sent.includes('asks: “') ? call : null);
      await asks(id);
    }
    expect(review.mock.calls.map(([task]) => task.replace('#', ''))).toEqual([id]);
    const rows = b.store.goalTasks(goalId);
    expect([answers.some((text) => text.includes('WORDS OF A GOAL')), rows.ok && rows.value.length]).toEqual([false, 0]);
    await stop();
  });

  it.each([[true, true], [false, undefined]] as const)('raises its cards for this machine where it runs as the person: %s', async (here, only) => {
    const { b, carded, stop } = await given([]);
    vi.spyOn(b.tasks, 'profile').mockReturnValue('manual');
    calls = () => ({ name: 'ask_user', input: { text: 'commas or tabs?', options: ['commas', 'tabs'] } });
    const running = b.front.run('go on', here ? { here } : { from: 'a program' });
    const card = await carded();
    expect([card?.text, card?.here]).toEqual(['commas or tabs?', only]);
    b.asker.answer(card?.questionId ?? '', 'tabs');
    await running;
    await stop();
  });
});
