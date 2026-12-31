import { describe, expect, it } from 'vitest';
import { stampedSchema, type Stamped } from '../core/events.js';
import { TAKEN } from '../core/words.js';
import { waitingTasks } from './derive.js';
import { initial, reduce, reduceClient, type Question } from './state.js';
import { MAX_TRANSCRIPT_LINES } from './keys.js';

describe('screen reducer', () => {
  it('streams deltas into one reply line and closes it on done', () => {
    let s = initial('x');
    s = reduce(s, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'he', seq: 2, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'llo', seq: 3, at: 0, repo: '' });
    expect(s.busy).toBe(true);
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0 }, ttftMs: 12, totalMs: 40, seq: 4, at: 7, repo: '' });
    // …and the turn's own end is a line of its own, carrying the event's span, spend and clock (2026-09-16).
    expect(s.lines).toEqual([
      { kind: 'you', text: 'hi', at: 0, turnId: 't1', seq: 0 },
      { kind: 'reply', turnId: 't1', text: 'hello', done: true, seq: 1 },
      { kind: 'ended', turnId: 't1', ms: 40, tokens: 5, at: 7, seq: 2 },
    ]);
    expect(s.busy).toBe(false);
    expect(s.tokens).toEqual({ input: 3, output: 2, cacheRead: 1 });
  });
  // Front-door E1: a slash command is an action, answered beside a chat turn still streaming. Its end used to end the
  // screen's one turn: the chat still answering was drawn idle, and its turn was gone.
  it('stays busy on the chat\'s turn when a command answered beside it ends first', () => {
    const DONE = { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, repo: '' };
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why is the build red', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'command', input: '/pause 3', seq: 2, at: 1, repo: '' });
    // The turn on show is the chat's, not the action that began after it: a stop is for what you are watching (E2).
    expect(s.turn).toBe('t1');
    s = reduce(s, { type: 'turn.done', turnId: 't2', ...DONE, seq: 3, at: 2 });
    expect([s.busy, s.turn]).toEqual([true, 't1']);
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'the lint step', seq: 4, at: 3, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't1', ...DONE, seq: 5, at: 4 });
    expect([s.busy, s.turn]).toEqual([false, null]);
  });
  // A card of a kind a newer daemon added still holds its work until answered: it is a card here, with its answers.
  it('keeps a card of a kind it has no name for on the screen until it is answered', () => {
    const asked = stampedSchema.parse({ type: 'question.asked', questionId: 'q1', text: 'spend $4 on a bigger model?', options: ['yes', 'no'], kind: 'spend', seq: 1, at: 0, repo: '' });
    let s = reduce(initial('x'), asked);
    expect(s.questions.map((q) => [q.questionId, q.text, q.options, q.kind])).toEqual([['q1', 'spend $4 on a bigger model?', ['yes', 'no'], 'unknown:spend']]);
    s = reduce(s, { type: 'question.answered', questionId: 'q1', answer: 'no', seq: 2, at: 1, repo: '' });
    expect(s.questions).toEqual([]);
  });
  it('leaves the time a chat card waited on you out of the turn\'s worked time, and keeps it apart', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'commit this work', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'Setting up git.', seq: 2, at: 500, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'set up git?', options: ['set it up', 'not now'], turnId: 't1', seq: 2, at: 1000, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: 'q2', text: 'a worker asks', options: ['y', 'n'], taskId: '7', seq: 3, at: 2000, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: 'q3', text: 'copy the folder?', options: ['y', 'n'], turnId: 't1', cliOwn: true, seq: 3, at: 2000, repo: '' });
    expect(s.questions.map((q) => q.cliOwn)).toEqual([undefined, undefined, true]);
    s = reduce(s, { type: 'question.answered', questionId: 'q3', answer: 'n', seq: 3, at: 2000, repo: '' });
    s = reduce(s, { type: 'question.answered', questionId: 'q1', answer: 'not now', seq: 4, at: 3_601_000, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage, ttftMs: 1, totalMs: 3_612_000, seq: 5, at: 3_612_000, repo: '' });
    expect(s.lines.flatMap((l) => (l.kind === 'ended' ? [[l.ms, l.waited]] : []))).toEqual([[12_000, 3_600_000]]);
  });
  it('counts a wait only on the turn’s own cards: those that name it, and one its own call raised about another folder', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const waitedOn = (card: { readonly repo: string; readonly callId?: string; readonly turnId?: string }): unknown => {
      let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'fix the bugs', seq: 1, at: 0, repo: '/kanban' });
      s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'shell', input: {}, seq: 2, at: 1000, repo: '/kanban' });
      s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'Fixed.', seq: 3, at: 2000, repo: '/kanban' });
      s = reduce(s, stampedSchema.parse({ type: 'question.asked', questionId: 'q1', text: 'allow it?', options: ['y', 'n'], ...card, seq: 4, at: 3000 }));
      s = reduce(s, { type: 'question.answered', questionId: 'q1', answer: 'y', seq: 5, at: 20_000, repo: card.repo });
      s = reduce(s, { type: 'turn.done', turnId: 't1', usage, ttftMs: 1, totalMs: 60_000, seq: 6, at: 60_000, repo: '/kanban' });
      return s.lines.flatMap((l) => (l.kind === 'ended' ? [[l.ms, l.waited]] : []));
    };
    expect(waitedOn({ repo: '/express' })).toEqual([[60_000, undefined]]);
    expect(waitedOn({ repo: '/express', callId: 'another repo’s call' })).toEqual([[60_000, undefined]]);
    expect(waitedOn({ repo: '/kanban', turnId: 't1' })).toEqual([[43_000, 17_000]]);
    expect(waitedOn({ repo: '/kanban', turnId: 't2' })).toEqual([[60_000, undefined]]);
    expect(waitedOn({ repo: '/express', turnId: 't1' })).toEqual([[60_000, undefined]]);
    // Briefy's own card, or one kept from before cards named their turn.
    expect(waitedOn({ repo: '/kanban' })).toEqual([[60_000, undefined]]);
    expect(waitedOn({ repo: '/new-project', callId: 'c1' })).toEqual([[43_000, 17_000]]);
  });
  it('opens the chat’s own card about another folder in its window, and times it; another chat’s it holds apart, untimed', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const asked = (callId?: string): unknown => {
      let s = reduce({ ...initial('x'), folder: '/kanban' }, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'make a site', seq: 1, at: 0, repo: '/kanban' });
      s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'delegate', input: {}, seq: 2, at: 1000, repo: '/kanban' });
      s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'set up git?', options: ['y', 'n'], ...(callId === undefined ? {} : { callId }), seq: 3, at: 3000, repo: '/new-project' });
      const open = [s.questions.length, s.elsewhere.length];
      s = reduce(s, { type: 'question.answered', questionId: 'q1', answer: 'y', seq: 4, at: 20_000, repo: '/new-project' });
      s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'Made.', seq: 5, at: 21_000, repo: '/kanban' });
      s = reduce(s, { type: 'turn.done', turnId: 't1', usage, ttftMs: 1, totalMs: 60_000, seq: 6, at: 60_000, repo: '/kanban' });
      return [...open, ...s.lines.flatMap((l) => (l.kind === 'ended' ? [l.waited] : []))];
    };
    expect(asked('c1')).toEqual([1, 0, 17_000]);
    expect(asked('another chat’s')).toEqual([0, 1, undefined]);
    expect(asked()).toEqual([0, 1, undefined]);
  });
  it('counts a card’s wait only from the turn’s last sign of work beside it', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, SECOND = 1000;
    /** A command's card up from second 10, then `beside` while it is up, and the turn over at 1600: worked and waited, in seconds. */
    const footer = (beside: (add: (e: Parameters<typeof reduce>[1]) => void) => void): unknown => {
      let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'write the vault', seq: 1, at: 0, repo: '/r' });
      const add = (e: Parameters<typeof reduce>[1]): void => { s = reduce(s, e); };
      add({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'shell', input: {}, seq: 2, at: 5 * SECOND, repo: '/r' });
      add({ type: 'question.asked', questionId: 'q1', text: 'allow it?', options: ['y', 'n'], turnId: 't1', seq: 3, at: 10 * SECOND, repo: '/r' });
      beside(add);
      add({ type: 'turn.delta', turnId: 't1', text: 'Built.', seq: 90, at: 1599 * SECOND, repo: '/r' });
      add({ type: 'turn.done', turnId: 't1', usage, ttftMs: 1, totalMs: 1600 * SECOND, seq: 91, at: 1600 * SECOND, repo: '/r' });
      return s.lines.flatMap((l) => (l.kind === 'ended' ? [[l.ms / SECOND, (l.waited ?? 0) / SECOND]] : []));
    };
    const result = (at: number, turnId = 't1', repo = '/r'): Parameters<typeof reduce>[1] => ({ type: 'tool.result', turnId, callId: 'c2', name: 'read_file', output: 'ok', ms: 1, seq: 10, at: at * SECOND, repo });
    const answered = (at: number): Parameters<typeof reduce>[1] => ({ type: 'question.answered', questionId: 'q1', answer: 'y', seq: 20, at: at * SECOND, repo: '/r' });
    // The card went with its command, and the turn worked on.
    expect(footer((add) => { add(answered(125)); add(result(125)); })).toEqual([[1485, 115]]);
    // The card stood while the turn worked on beside it, to the end or until its last call came back.
    expect(footer((add) => { add(result(125)); })).toEqual([[1599, 1]]);
    expect(footer((add) => { add(result(60)); add(answered(660)); })).toEqual([[1000, 600]]);
    // Another turn's work beside the card is none of this one's.
    expect(footer((add) => { add(result(60, 't2')); add(result(70, 't1', '/other')); add(answered(110)); })).toEqual([[1500, 100]]);
  });
  it('times a turn as worked, not waited, when the only card up was left open before it began', () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let s = reduce(initial('x'), { type: 'question.asked', questionId: 'old', text: 'run soffice as you?', options: ['y', 'n'], seq: 1, at: 1000, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'trim the video', seq: 2, at: 60_000, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't2', text: 'Trimmed it.', seq: 3, at: 70_000, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't2', usage, ttftMs: 1, totalMs: 22_000, seq: 4, at: 82_000, repo: '' });
    expect(s.lines.flatMap((l) => (l.kind === 'ended' ? [[l.ms, l.waited]] : []))).toEqual([[22_000, undefined]]);
  });
  it('stays busy through a chat turn that works in its tools for minutes with no word, whatever answers beside it', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'build the deck', seq: 1, at: 0, repo: '' });
    const later = 10 * 60_000;
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'shell', input: {}, seq: 2, at: 1_000, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'event', input: 'task #9 done', seq: 5, at: later, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't2', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, repo: '', seq: 6, at: later + 1 });
    expect([s.busy, s.turn]).toEqual([true, 't1']);
  });
  it('keeps your echo for your own line when another sender says the same words first (E2)', () => {
    let s = reduceClient(initial('x'), { type: 'local.echo', text: 'run the tests' });
    s = reduce(s, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'run the tests', from: 'briefy say', seq: 1, at: 1, repo: '' });
    expect(s.lines.map((l) => (l.kind === 'you' ? [l.text, l.echo ?? false, l.from ?? 'you'] : l.kind))).toEqual([['run the tests', true, 'you'], ['run the tests', false, 'briefy say']]);
  });
  it('drops the previous model context, policy and response latency when selecting another model', () => {
    const seen = reduce(initial('model-a'), { type: 'turn.done', turnId: 't1', usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0 }, ttftMs: 12, totalMs: 40, held: 19000, window: 1000000, contextPolicy: { kind: 'checkpoint', limit: 120000 }, seq: 1, at: 0, repo: '' });
    expect(seen.contextPolicy).toEqual({ kind: 'checkpoint', limit: 120000 });
    const next = reduce(seen, { type: 'front.selected', candidate: 'model-b', reason: 'picked', seq: 2, at: 0, repo: '' });
    expect([next.held, next.window, next.served, next.contextPolicy, next.lastTtftMs]).toEqual([null, null, null, null, null]);
    // The same conversation on another of its models: what it holds, and how it runs, stand.
    const kept = reduce({ ...seen, launch: 'yours' }, { type: 'front.selected', candidate: 'model-b', reason: 'picked', kept: true, seq: 2, at: 0, repo: '' });
    expect([kept.candidate, kept.held, kept.launch, kept.window, kept.contextPolicy]).toEqual(['model-b', seen.held, 'yours', null, null]);
  });
  it('says every move to another chat model, and why, and nothing where the model stays', () => {
    const moved = reduce(initial('none:no-model'), { type: 'front.selected', candidate: 'raw-ollama:qwen3:8b', reason: 'the chat model you chose', seq: 1, at: 0, repo: '' });
    const again = reduce(moved, { type: 'front.selected', candidate: 'raw-ollama:qwen3:8b', reason: 'signed in again', seq: 2, at: 0, repo: '' });
    expect(again.lines).toMatchObject([{ kind: 'note', text: 'Chat model: qwen3:8b · the chat model you chose' }]);
  });
  /** A local turn costs nothing: the curator or a fixed reply answers it, and no model is touched (R1). */
  const NOTHING = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const turn = (kind: 'chat' | 'command', input: string, text: string): readonly Parameters<typeof reduce>[1][] => [
    { type: 'turn.started', turnId: 't9', kind, input, seq: 1, at: 0, repo: '' },
    { type: 'turn.delta', turnId: 't9', text, seq: 2, at: 0, repo: '' },
    { type: 'turn.done', turnId: 't9', usage: NOTHING, ttftMs: 1, totalMs: 1, seq: 3, at: 0, repo: '' },
  ];
  const after = (events: readonly Parameters<typeof reduce>[1][]): ReturnType<typeof initial> => events.reduce(reduce, initial('x'));

  it('keeps an outcome command and its answer, since the corner that says it expires', () => {
    const done = after(turn('command', '/pause 3', 'paused #3'));
    expect(done.lines).toMatchObject([{ kind: 'you', text: '/pause 3' }, { kind: 'reply', text: 'paused #3', done: true }, { kind: 'ended' }]);
    expect(done.busy).toBe(false);
    // …and the turn is no longer the quiet one, so the next answer is not swallowed with it.
    expect(done.quiet).toBeNull();
  });

  it('keeps the word that a merge was accepted, for as long as its result is still to come', () => {
    const taken = after(turn('command', '/merge 3', `/merge 3 ${TAKEN}`));
    expect(taken.lines).toMatchObject([{ kind: 'you', text: '/merge 3' }, { kind: 'reply', text: `/merge 3 ${TAKEN}` }, { kind: 'ended' }]);
    expect([taken.busy, taken.quiet]).toEqual([false, null]);
  });

  it('confirms the echo of an outcome command rather than printing it twice', () => {
    const sent = reduceClient(initial('x'), { type: 'local.echo', text: '/pause 3' });
    const answered = turn('command', '/pause 3', 'paused #3').reduce(reduce, sent);
    expect(answered.lines.filter((l) => l.kind === 'you')).toHaveLength(1);
  });

  it('leaves a command that a modal answers out of the conversation', () => {
    expect(after(turn('command', '/why m3', 'm3 rule: never push')).lines).toEqual([]);
  });

  it('leaves everything else exactly where it was', () => {
    // A chat turn, and the reads that still answer in the conversation because no surface holds them yet
    // (`/status`, `/trace`), keep both rows: what is quieted is a command that *has* somewhere better to go.
    for (const [kind, input] of [['chat', 'hi'], ['command', '/trace 3'], ['command', '/status']] as const) {
      expect(after(turn(kind, input, 'an answer')).lines.map((l) => l.kind), input).toEqual(['you', 'reply', 'ended']);
    }
  });

  it('keeps the refusal of a quiet turn in the transcript, under the line that earned it', () => {
    // 2026-09-22 row 7: the corner says it and the corner expires, so this used to leave `s.lines` empty and
    // the developer, reading the screen a few seconds later, concluded the merge had simply happened.
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't9', kind: 'command', input: '/merge 3', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.error', turnId: 't9', message: 'nothing to merge', seq: 2, at: 0, repo: '' });
    expect(s.lines.map((l) => l.kind)).toEqual(['you', 'failed']);
    // Both halves: the question is as much of the record as the answer, since `turn.error` carries no name.
    expect(s.lines.map((l) => (l.kind === 'you' || l.kind === 'failed' ? l.text : ''))).toEqual(['/merge 3', 'nothing to merge']);
    expect(s.busy).toBe(false);
    expect(s.quiet).toBeNull();
  });

  it('draws a turn whose line went on elsewhere as a note, not a failure', () => {
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't8', kind: 'chat', input: 'build it', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.error', turnId: 't8', message: 'this folder is a repo now — the line goes on there', moved: true, seq: 2, at: 0, repo: '' });
    expect(s.lines.map((l) => l.kind)).not.toContain('failed');
    expect(s.lines.at(-1)).toMatchObject({ kind: 'note', text: 'this folder is a repo now — the line goes on there' });
  });

  it("keeps a phone's read of a room's turns out of the conversation, but not its other lines", () => {
    // A phone's reads are not drawn as `your phone › /turns 4818` rows, each with the list under it.
    const phone = (input: string): readonly Parameters<typeof reduce>[1][] => turn('command', input, 'an answer').map((e) => (e.type === 'turn.started' ? { ...e, from: 'your phone' } : e));
    expect(after(phone('/turns 4818')).lines).toEqual([]);
    expect(after(phone('/turns 4818 2')).lines).toEqual([]);
    expect(after(phone('/done 4818')).lines.map((l) => l.kind)).toEqual(['you', 'reply', 'ended']);
    // Typed at the desk, it is still answered here.
    expect(after(turn('command', '/turns 4818', 'an answer')).lines.map((l) => l.kind)).toEqual(['you', 'reply', 'ended']);
  });

  it('keeps the answer of a merge that landed, as it keeps a refused one', () => {
    expect(after(turn('command', '/merge 3', 'merged task #3 (briefy/task-3) into main')).lines.map((l) => (l.kind === 'you' || l.kind === 'reply' ? l.text : l.kind)))
      .toEqual(['/merge 3', 'merged task #3 (briefy/task-3) into main', 'ended']);
  });

  it('queues pending questions and removes each when answered', () => {
    let s = initial('x');
    s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'merge?', options: ['y', 'n'], seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: 'q2', text: 'push?', options: [], seq: 2, at: 0, repo: '' });
    expect(s.questions.map((q) => q.questionId)).toEqual(['q1', 'q2']);
    s = reduce(s, { type: 'question.answered', questionId: 'q1', answer: 'y', seq: 3, at: 0, repo: '' });
    expect(s.questions.map((q) => q.questionId)).toEqual(['q2']);
  });
  it('shows one card for a permission, whichever event arrives first, and clears it when answered', () => {
    let s = initial('x');
    const id = 'p-w1-1770000000000';
    s = reduce(s, { type: 'permission.request', requestId: id, taskId: '4', workerId: 'w1', tool: 'Edit', what: 'Edit a.ts', blastRadius: 'one file in the worktree', reversible: true, input: { file_path: 'a.ts' }, seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: id, text: 'w1: Edit a.ts', options: ['allow', 'deny', 'always'], seq: 2, at: 0, repo: '' });
    expect(s.questions).toHaveLength(1);
    expect(s.questions[0]?.text).toContain('one file in the worktree');
    s = reduce(s, { type: 'question.answered', questionId: id, answer: 'allow', seq: 3, at: 0, repo: '' });
    expect(s.questions).toHaveLength(0);
  });
  it('offers the answers the gate asked with, and what each covers, whichever event arrives first: no always where none was offered', () => {
    const request: Stamped = { type: 'permission.request', requestId: 'p-1', taskId: '4', workerId: 'w1', tool: 'Bash', what: 'run outside the sandbox: swift build', blastRadius: 'runs as you, outside the sandbox, in /w', reversible: false, input: {}, seq: 1, at: 0, repo: '' };
    const question: Stamped = { type: 'question.asked', questionId: 'p-1', text: 'w1: run outside the sandbox: swift build', options: ['allow', 'session', 'deny'], consequences: { session: 'Bash(swift build:*)' }, seq: 2, at: 0, repo: '' };
    for (const order of [[request, question], [question, request]]) {
      const s = order.reduce((at, e) => reduce(at, e), initial('x'));
      expect([s.questions.length, s.questions[0]?.options, s.questions[0]?.consequences, s.questions[0]?.text.includes('runs as you')]).toEqual([1, ['allow', 'session', 'deny'], { session: 'Bash(swift build:*)' }, true]);
    }
  });
  it('draws a refusal nobody was asked about as a pair, and nothing for one the user just answered', () => {
    let s = initial('x');
    const id = 'p-w1-1';
    const request = { type: 'permission.request', requestId: id, taskId: '1', workerId: 'w1', tool: 'Bash', what: 'run: rm -rf dist', blastRadius: 'shell in the worktree', reversible: false, input: {}, seq: 1, at: 0, repo: '' } as const;
    s = reduce(s, request);
    s = reduce(s, { type: 'permission.decision', requestId: id, decision: 'deny', seq: 2, at: 0, repo: '' });
    const last = s.lines.at(-1);
    expect(last?.kind === 'pair' && last.subject).toBe('denied · rm -rf dist');
    s = reduce(s, request);
    s = reduce(s, { type: 'question.answered', questionId: id, answer: 'allow', seq: 3, at: 0, repo: '' });
    // Answered: the card closes and nothing is said — no `answered allow` orphan (UITodo C).
    const lines = s.lines.length;
    s = reduce(s, { type: 'permission.decision', requestId: id, decision: 'allow', seq: 4, at: 0, repo: '' });
    expect(s.lines).toHaveLength(lines);
    expect(s.lines.some((l) => l.kind === 'note')).toBe(false);
  });
  // Walk 7, 2026-11-29: one card that timed out read as two lines, `denied · npm test` and `paused — nobody answered`.
  it.each(['unanswered', 'deny'] as const)('says a card nobody answered once: the pause, with what it would have run (recorded as %s)', (decision) => {
    let s = initial('x');
    s = reduce(s, { type: 'permission.request', requestId: 'p-9', taskId: '10', workerId: 'w1', tool: 'Bash', what: 'run: npm test', blastRadius: 'shell in the worktree', reversible: false, input: {}, seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'permission.decision', requestId: 'p-9', decision, seq: 2, at: 0, repo: '' });
    s = reduce(s, { type: 'task.paused', taskId: '10', why: '— nobody answered its card, kept to ask again', lift: '/resume 10', seq: 3, at: 0, repo: '' });
    const pairs = s.lines.flatMap((l) => (l.kind === 'pair' ? [`${l.subject} | ${l.result}`] : []));
    expect(pairs).toEqual(['paused — nobody answered its card (npm test), kept to ask again | /resume 10']);
  });
  // Walk 8: a window reopened on a history that starts after the task was filed kept `paused by you` while it ran again.
  it('drops a paused row with no block here once its task runs again', () => {
    const paused = reduce(initial('x'), { type: 'task.paused', taskId: '5', why: 'by you', lift: '/resume 5', seq: 1, at: 0, repo: '' });
    expect(paused.lines.map((l) => l.kind)).toEqual(['pair']);
    const running = reduce(paused, { type: 'task.started', taskId: '5', workerId: 'w5', adapter: 'raw-ollama', cwd: '/w', rulesHash: 'r', cardHash: 'c', reason: 'first', light: false, seq: 2, at: 0, repo: '' });
    expect(running.lines).toEqual([]);
  });
  it('says a card’s run by what it can change: a worktree shell is no irreversible act', () => {
    const asked = (blastRadius: string, { reversible }: { readonly reversible: boolean }): string | undefined => reduce(initial('x'), { type: 'permission.request', requestId: 'p-1', taskId: '1', workerId: 'w1', tool: 'Bash', what: 'run: x', blastRadius, reversible, input: {}, seq: 1, at: 0, repo: '' }).questions[0]?.text;
    expect(asked('shell in the worktree', { reversible: false })).toBe('w1: run: x · shell in the worktree · can change files in the worktree');
    expect(asked('shell reaching OUTSIDE the worktree', { reversible: false })).toBe('w1: run: x · shell reaching OUTSIDE the worktree · irreversible');
    expect(asked('shell in the worktree', { reversible: true })).toBe('w1: run: x · shell in the worktree');
  });
  it('marks the task a permission card blocks, and no task for a card that names none', () => {
    let s = initial('x');
    s = reduce(s, { type: 'permission.request', requestId: 'p-w1-1770000000000', taskId: '7', workerId: 'w1', tool: 'bash', what: 'rm -rf build', blastRadius: 'repo', reversible: false, input: {}, seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'plan?', options: ['y'], seq: 2, at: 0, repo: '' });
    expect([...waitingTasks(s.questions)]).toEqual(['7']);
    s = reduce(s, { type: 'permission.decision', requestId: 'p-w1-1770000000000', decision: 'deny', seq: 3, at: 0, repo: '' });
    expect([...waitingTasks(s.questions)]).toEqual([]);
  });

  it('reopens the room on the last exchange, the reply whole (R27)', () => {
    let s = initial('x');
    const wall = Array.from({ length: 30 }, (_, i) => `line ${String(i)}`).join('\n');
    s = reduce(s, { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'first', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'short answer', seq: 2, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 0, repo: '' });
    // A command that still answers in the conversation: `/help` opens the menu now and never reaches a turn.
    s = reduce(s, { type: 'turn.started', turnId: 't2', kind: 'command', input: '/status', seq: 4, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't2', text: wall, seq: 5, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't2', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 6, at: 0, repo: '' });
    // Reopening keeps **everything**: the work pane is a scrolling region and the wheel reaches the whole of
    // it, so there is nothing to fold and no `^O` left to point at (§1, §4.7).
    const back = reduceClient(s, { type: 'local.reopen' });
    expect(back.lines).toEqual(s.lines);
    expect(back.lines.some((l) => l.kind === 'note' && l.text.includes('earlier lines'))).toBe(false);
    expect(back.lines[0]).toMatchObject({ kind: 'you', text: 'first' });
    // Whole, not folded: the room scrolls, and a folded reply reads as scrolling that does not work. The
    // turn's own end follows the reply.
    const reply = back.lines.at(-2);
    expect(reply?.kind === 'reply' && reply.text.split('\n').length).toBe(30);
    expect(back.lines.at(-1)?.kind).toBe('ended');
    // A short conversation reopens whole.
    expect(reduceClient(s, { type: 'local.note', text: 'x' }).lines.length).toBe(s.lines.length + 1);
  });

  // Where the lines are not kept, the room says so (the reference CLIs' "N previous messages"): a tail cut short, or a
  // room past its cap. A fresh conversation — `/clear`, the daemon's `chat.cleared` — starts whole again.
  it('marks a room that holds only the tail of its conversation, and a fresh one as whole', () => {
    expect(reduceClient(initial('x'), { type: 'local.reopen' }).older).toBeUndefined();
    // Reopening marks where the live lines start: the lines before were read back (`offer.ts latestOffer`).
    expect([initial('x').heardFrom, reduceClient({ ...initial('x'), nextSeq: 7 }, { type: 'local.reopen' }).heardFrom]).toEqual([undefined, 7]);
    const cut = reduceClient(initial('x'), { type: 'local.reopen', older: true });
    expect(cut.older).toBe(true);
    expect(reduceClient(cut, { type: 'local.clear' }).older).toBe(false);
    expect(reduce(cut, { type: 'chat.cleared', seq: 1, at: 0, repo: '' }).older).toBe(false);
    let s = initial('x');
    for (let i = 0; i < MAX_TRANSCRIPT_LINES; i += 1) s = reduceClient(s, { type: 'local.note', text: `note ${String(i)}` });
    expect(s.older).toBeUndefined();
    expect(reduceClient(s, { type: 'local.note', text: 'one more' }).older).toBe(true);
  });

  it('/clear empties the lines and nothing else: an open card and the counts stay', () => {
    let s = reduceClient(initial('x'), { type: 'local.note', text: 'a note worth clearing' });
    s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'ok?', options: [], seq: 4, at: 0, repo: '' });
    expect(s.lines).toHaveLength(1);
    const cleared = reduceClient(s, { type: 'local.clear' });
    expect(cleared.lines).toEqual([]);
    expect(cleared.questions).toHaveLength(1);
    expect(cleared.tokens).toEqual(s.tokens);
  });

  // 2026-12-15: "… and add", a task's card, then " a Contributing section" under it as a reply of its own.
  it('goes on with a sentence over the news that landed under it, and opens a new reply after a call', () => {
    const at = { seq: 1, at: 0, repo: '' }, said = (text: string) => ({ type: 'turn.delta' as const, turnId: 't1', text, ...at });
    const replies = (screen: typeof s): readonly string[] => screen.lines.flatMap((l) => (l.kind === 'reply' ? [l.text] : []));
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'two jobs', ...at });
    s = reduce(s, said('One, and'));
    s = reduceClient(s, { type: 'local.note', text: 'news' });
    s = reduce(s, said(' two.'));
    expect(replies(s)).toEqual(['One, and two.']);
    s = reduce(s, { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'recall', input: {}, ...at });
    expect(replies(reduce(s, said('Three.')))).toEqual(['One, and two.', 'Three.']);
  });

  // Task row 104: turn ids start again at every daemon's boot, so a replay across two holds an old `t1` — and a quiet
  // command numbered `t1` in the later one drew its end under that old answer, a bare `✳ 2s · done` with nothing above.
  it('draws a turn\'s end under its own answer only, whatever an earlier daemon numbered its turns', () => {
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let s = reduce(initial('x'), { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hello', seq: 1, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'hi there', seq: 2, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage: none, ttftMs: 1, totalMs: 1, seq: 3, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.started', turnId: 't1', kind: 'command', input: '/why m3', seq: 4, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.delta', turnId: 't1', text: 'm3 rule: never push', seq: 5, at: 0, repo: '' });
    s = reduce(s, { type: 'turn.done', turnId: 't1', usage: none, ttftMs: 1, totalMs: 2600, seq: 6, at: 0, repo: '' });
    expect(s.lines.flatMap((l) => (l.kind === 'ended' ? [l.ms] : []))).toEqual([1]);
  });

  // Task row 104, the review: `^Z` after leaving put the conversation back, read afresh — only the lines are rebuilt
  // from it, so a card that is up and what the session counted stand as they were.
  it('fills the room again from a fresh read on local.clear with events, and keeps everything but the lines', () => {
    let s = reduceClient(initial('x'), { type: 'local.note', text: 'the empty room\'s note' });
    s = reduce(s, { type: 'question.asked', questionId: 'q1', text: 'ok?', options: [], seq: 9, at: 0, repo: '' });
    const read = [
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'from before', seq: 1, at: 0, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: 'its answer', seq: 2, at: 0, repo: '' },
    ] as const;
    const again = reduceClient(s, { type: 'local.clear', events: [...read] });
    expect(again.lines.map((l) => ('text' in l ? l.text : l.kind))).toEqual(['from before', 'its answer']);
    expect([again.questions.length, again.tokens]).toEqual([1, s.tokens]);
  });

  // Task row 104: the daemon's mark that the conversation starts again — this terminal's `/clear`, another's, or the
  // folder leaving the sidebar — empties every client standing in it, and the guess about the old one goes with it.
  it('empties the room on the daemon\'s chat.cleared, the guess at the next line with it', () => {
    let s = reduceClient(initial('x'), { type: 'local.note', text: 'from before' });
    s = reduce(s, { type: 'front.suggested', turnId: 't1', line: 'push it', seq: 1, at: 0, repo: '' });
    const cleared = reduce(s, { type: 'chat.cleared', seq: 2, at: 0, repo: '' });
    expect([cleared.lines, cleared.guess]).toEqual([[], null]);
  });
});

describe('a restarted thread', () => {
  it('says in one line what it carried: the open ledger by kind and the turns', () => {
    const at = { candidate: 'c', held: 126_117, seq: 1, at: 0, repo: '' } as const;
    const s = reduce(initial('x'), { type: 'front.restarted', ...at, carried: 6, decisions: 7, facts: 0, asks: 2 });
    expect(s.lines.at(-1)).toMatchObject({ kind: 'note', text: 'new thread · the old one held 126k · carried 7 decisions, 2 open asks, the last 6 turns' });
    expect(reduce(initial('x'), { type: 'front.restarted', ...at, carried: 1, decisions: 0, facts: 1, asks: 0 }).lines.at(-1)).toMatchObject({ text: 'new thread · the old one held 126k · carried 1 fact, the last turn' });
    expect(reduce(initial('x'), { type: 'front.restarted', ...at, whole: 1, carried: 3, letGo: true, decisions: 0, facts: 0, asks: 0 }).lines.at(-1)).toMatchObject({ text: 'new thread · the old one held 126k · carried the last turn whole, 3 before it in words · older tool outputs were let go before that' });
    expect(reduce(initial('x'), { type: 'front.restarted', ...at, carried: 0, decisions: 0, facts: 0, asks: 0 }).lines.at(-1)).toMatchObject({ text: 'new thread · the old one held 126k · carried nothing' });
    expect(reduce(initial('x'), { type: 'front.restarted', ...at, held: 0, lost: true, carried: 6, decisions: 0, facts: 0, asks: 0 }).lines.at(-1)).toMatchObject({ text: 'new thread · the saved conversation could not be opened · carried the last 6 turns' });
  });
});

describe('the guess at your next line (task row 96)', () => {
  it('is kept from the daemon’s word until the next turn starts', () => {
    const s = reduce(initial('x'), { type: 'front.suggested', turnId: 't1', line: 'push it', seq: 1, at: 0, repo: '' });
    expect(s.guess).toEqual({ turnId: 't1', line: 'push it' });
    expect(reduce(s, { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'no, wait', seq: 2, at: 0, repo: '' }).guess).toBeNull();
  });
});

describe('the relay on the strip (M17 17.3)', () => {
  it('follows relay.changed, and a deferred card goes to the back of the queue', () => {
    const up = reduce(initial('x'), { type: 'relay.changed', up: true, seq: 1, at: 0 });
    expect(up.relay).toBe(true);
    expect(reduce(up, { type: 'relay.changed', up: false, seq: 2, at: 0 }).relay).toBe(false);
    const two: Question[] = [{ questionId: 'a', text: 'a?', options: [] }, { questionId: 'b', text: 'b?', options: [] }];
    const s = { ...initial('x'), questions: two };
    expect(reduceClient(s, { type: 'local.card.defer' }).questions.map((q) => q.questionId)).toEqual(['b', 'a']);
    expect(reduceClient({ ...s, questions: two.slice(0, 1) }, { type: 'local.card.defer' }).questions.map((q) => q.questionId)).toEqual(['a']);
    // `←` walks it the other way: the last card comes to the front, and the two meet again.
    const three: Question[] = [...two, { questionId: 'c', text: 'c?', options: [] }];
    expect(reduceClient({ ...s, questions: three }, { type: 'local.card.defer', back: true }).questions.map((q) => q.questionId)).toEqual(['c', 'a', 'b']);
    expect(reduceClient(reduceClient({ ...s, questions: three }, { type: 'local.card.defer' }), { type: 'local.card.defer', back: true }).questions.map((q) => q.questionId)).toEqual(['a', 'b', 'c']);
  });
});

describe('a goal’s estimate on the screen (T19 row 6, plan §10 g5)', () => {
  const planned = { type: 'goal.planned' as const, goalId: 'g1', line: 'move the limiter', tasks: [], estimate: { ms: 600_000, costUsd: 0.51, tokens: 64_000, from: 12 }, note: '', file: '', seq: 1, at: 0, repo: '' };
  it('keeps the newest planned goal’s estimate while the goal runs, and drops it when the goal is over', () => {
    const s = reduce(initial('x'), planned);
    expect(s.estimate).toEqual({ goalId: 'g1', tokens: 64_000, costUsd: 0.51 });
    expect(reduce(s, { type: 'goal.dropped', goalId: 'g1', state: 'awaiting', reason: 'can resume', seq: 2, at: 0, repo: '' }).estimate).toEqual(s.estimate);
    for (const state of ['failed', 'dropped', undefined] as const) {
      expect(reduce(s, { type: 'goal.dropped', goalId: 'g1', state, reason: 'plan ended', seq: 2, at: 0, repo: '' }).estimate).toBeNull();
      // Another goal ending leaves this one's estimate where it is.
      expect(reduce(s, { type: 'goal.dropped', goalId: 'g0', state, reason: 'other plan ended', seq: 2, at: 0, repo: '' }).estimate).toEqual(s.estimate);
    }
    expect(reduce(s, { type: 'goal.done', goalId: 'g1', summary: '', done: 1, failed: 0, notes: 0, seq: 2, at: 0, repo: '' }).estimate).toBeNull();
  });
  it('keeps nothing for a plan that came without an estimate', () => {
    expect(reduce(initial('x'), { ...planned, estimate: null }).estimate).toBeNull();
  });
});

describe('a refused permission (T19 row 5)', () => {
  const asked = { type: 'permission.request' as const, requestId: 'r1', taskId: '4', workerId: 'w4', tool: 'Bash', what: 'run: rm -rf build', blastRadius: 'the worktree', reversible: false, input: {}, seq: 1, at: 0, repo: '' };
  it('leaves one fail row where the card stood when you deny it, and none when you allow it', () => {
    const s = reduce(initial('x'), asked);
    const denied = reduce(s, { type: 'question.answered', questionId: 'r1', answer: 'deny', seq: 2, at: 0, repo: '' });
    expect(denied.questions).toEqual([]);
    expect(denied.lines.at(-1)).toMatchObject({ kind: 'pair', ink: 'fail', verb: '#4', subject: 'denied · rm -rf build', result: 'refused by you' });
    const allowed = reduce(s, { type: 'question.answered', questionId: 'r1', answer: 'allow', seq: 2, at: 0, repo: '' });
    expect(allowed.questions).toEqual([]);
    expect(allowed.lines).toEqual([]);
    const onPhone = (on: typeof s, questionId: string, answer: string): string | undefined => reduce(on, { type: 'question.answered', questionId, answer, phone: true, from: 'Pocket', seq: 2, at: 0, repo: '' }).lines.flatMap((l) => (l.kind === 'note' ? [l.text] : [])).at(-1);
    expect(onPhone(s, 'r1', 'allow')).toBe('Answered “Yes, once” on Pocket: w4: run: rm -rf build · the worktree · irreversible');
    expect(onPhone(s, 'r1', 'deny')).toBe('Answered “No, nothing runs” on Pocket: w4: run: rm -rf build · the worktree · irreversible');
    const plain = reduce(initial('x'), { type: 'question.asked', questionId: 'q1', text: 'Go on?', options: ['y', 'n'], kind: 'question', seq: 1, at: 0, repo: '' });
    expect([onPhone(plain, 'q1', 'y'), onPhone(plain, 'gone', 'n')]).toEqual(['Answered “Yes” on Pocket: Go on?', 'Answered “No” on Pocket']);
    // The daemon's own decision for the card you answered adds nothing more.
    expect(reduce(denied, { type: 'permission.decision', requestId: 'r1', decision: 'deny', seq: 3, at: 0, repo: '' }).lines).toHaveLength(1);
  });
});
