// **Routine news without a model** (task row 62, 2026-10-04). Every landing woke the front's model, and on the owner's
// store 81 such turns called no tool, 69 of them paid a model ~78 output tokens to re-word a line that already named
// its next command (first token p50 2.3 s, the whole turn 3.6 s). This boots a front on a model and lands news on its
// bus: a done task and a merge are said as they landed with nothing sent to the model, and a failure is still its.
import { describe, expect, it, vi } from 'vitest';
import { tempRepo, until } from '../workers/fixture.js';
import { chatOn } from './chat-fixture.js';
import { listeningModel, onlyModel } from './model-fixture.js';
import type { Provider, StreamEvent } from '../providers/types.js';
import { EMPTY_USAGE } from '../providers/types.js';
import { ANSWERS, FOLLOWS } from './front-follow.js';
import { taskIn, type Store } from '../memory/store.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';

const WAIT_MS = 5_000;
/** Every message the model was sent, one a turn. */
const sent: string[] = [];
/** What the model answers, whatever it was sent: never the news's own words, so a local answer is told apart. */
const MODEL_SAID = 'the model reported it';
/** The one model this machine has: the front opens on it, so nothing here is the offline front's own local answer. */
const MODEL = 'plan-b:model-b';
/** …or, where a test says so, one whose tools Briefy runs: it hands a job out on its first round, and answers on the rest. */
let handsOut = false;
const delegating = (): Provider => ({
  ...listeningModel(sent, () => MODEL_SAID), toolMode: 'dispatch', keepsHistory: false,
  // eslint-disable-next-line @typescript-eslint/require-await
  stream: async function* stream(req): AsyncGenerator<StreamEvent> {
    const last = req.messages.at(-1);
    sent.push(last?.role === 'user' ? last.content : (last?.role ?? ''));
    if (sent.length === 1) yield { type: 'tool_call', call: { id: 'c1', name: 'delegate', input: { task: 'add split', mode: 'implement' } } };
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

  /** The door a row keeps and the work its turn filed, read back by that turn's id. */
  const handedBy = (store: Store, id: string): readonly unknown[] => {
    const origin = taskIn(store, id)?.origin;
    return [origin?.kind, store.workFrom(origin?.ref ?? '')];
  };

  /** On full-auto and on manual: the front hands out one job, now running; `news` lands on its bus — first what must not
   *  wake it, then what may — and `said` is checked against what the model was sent after, on full-auto alone. */
  const onBothDials = async (news: (b: Awaited<ReturnType<typeof chatOn>>, id: string) => { readonly quiet: () => void; readonly landed: () => void }, said: (line: string, id: string) => boolean): Promise<void> => {
    handsOut = true;
    for (const dial of ['full-auto', 'manual'] as const) {
      const b = await chatOn(await tempRepo(), MODEL);
      sent.length = 0;
      const ran = await b.front.run('add split');
      expect(ran.ok && ran.value.filed).toHaveLength(1);
      if (dial === 'manual') await b.front.run('/mode manual');
      const before = sent.length, id = (ran.ok ? ran.value.filed[0] : undefined) ?? '';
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
    }), (line, id) => line.includes(FOLLOWS) && line.includes(`task #${id} failed`));
  });

  it('answers a worker’s question that only Briefy’s safe line met, while the work runs, on full-auto alone', async () => {
    const asked = (from: 'user' | 'supervisor', b: Awaited<ReturnType<typeof chatOn>>, id: string): void => { b.bus.emit({ type: 'task.answered', taskId: id, question: 'split on commas or tabs?', answer: 'take the option…', from }); };
    await onBothDials((b, id) => ({ quiet: () => { asked('user', b, id); }, landed: () => { asked('supervisor', b, id); } }),
      (line, id) => line.includes(ANSWERS) && line.includes(`#${id} asked “split on commas or tabs?”`) && line.includes(`/tell ${id}`));
  });
});
