// The three readings E144 is made of — and the ones `engine/card-close.test.ts` asserts, so the gate and the
// unit test can never come to mean two things (R7: one owner, two drivers).
//
// E144 — **nothing you typed is dropped** (2026-09-22 drive, row 10).
//
// The drive: *"Immediately after answering the full-auto handover card, a task line was typed and Enter pressed:
// no task filed, no echo in the chat, composer empty. Retyped seconds later it worked."* It was filed as not yet
// reduced to a repro. It reduces exactly: a card answered from this client stayed in `screen.questions` for the
// whole round trip to the daemon and back, so for that window it was still drawn, still holding the keys
// (`derive.ts focusOf`) and still the card a typed line answers (`derive.ts addressedCard`).
//
// Two shapes, both real, both on the drive's own cards:
//   · the dial's handover — two answers, so its keys are the digits `1` and `2`. Answer it, type `2 tests fail,
//     fix them`, and the `2` answers it a **second** time with `not yet`; the task is filed as `tests fail, fix
//     them`, a brief with its first character eaten.
//   · the card a task raises before it starts — words are its only answer, so it is addressed from the first
//     key. Answer it, type the next task line, and the line goes out as a second answer to the same question.
//     Nothing filed, nothing echoed, the composer empty. That is the row as it was written.
//
// So the gate is the whole claim and not one symptom: the keys, the line, and the way back. It is driven on the
// real client loop over a real terminal, and — this matters — **one key at a time**. A whole line fed at once is
// a paste, a paste never passes through the key table, and that is how every test that had one missed this.
import { z } from 'zod';
import { askedFor, emitted, hand, mount, mountRefusing, settle, type Mounted } from '../../engine/drive-fixture.js';
import { closedLine } from '../../harness/ask.js';
import type { Saw } from '../kit.js';
import { faultOf } from '../../harness/fault.js';

/** A card of two rows, as the dial's handover was before full-auto took no card (the owner, 2026-11-30). */
const ON = 'switch it on';
const LATER = 'not yet';
const HANDOVER = { type: 'question.asked' as const, questionId: 'qsw', text: 'full-auto is on the dial for /repo. Switch it on?', options: [ON, LATER], seq: 1, at: 1 };
/** The card a task raises before it starts, as `harness/spec-expand.ts` words it. */
const WORDS = { type: 'question.asked' as const, questionId: 'q62', text: 'Before task #62 starts, 1 thing the repo and memory do not settle:\n1. which store does the list live in?', options: [], taskId: '62', kind: 'question' as const, seq: 1, at: 1 };
/** A permission, for the half that must not regress: a card this client closed is still found by the event that
 *  settles it, so the refusal keeps its row. */
const PERMISSION = { type: 'permission.request' as const, requestId: 'p1', workerId: 'w1', taskId: '4', tool: 'shell', input: { command: 'rm -rf build' }, what: 'rm -rf build', blastRadius: 'the worktree', reversible: false, seq: 1, at: 1 };

const BRIEF = '2 tests fail, fix them';
const NEXT = 'add a reverse helper';
const STORE = 'sqlite';
/** What the daemon says when the card is already gone on its side (`harness/ask.ts closedLine`). */
const REFUSED = closedLine(undefined);
/** …as the conversation says it: on the failure's card, in its plain words (task row 117). */
const REFUSED_SAID = faultOf(REFUSED).what;

/** What the two calls carry, parsed rather than asserted (R9, R25): a call whose shape is wrong is not counted,
 *  and every case below counts as well as reads, so a miscount fails the gate rather than passing it quietly. */
const answerShape = z.object({ questionId: z.string(), answer: z.string() });
const turnShape = z.object({ input: z.string() });
const parsed = <T>(rows: readonly unknown[], shape: { readonly safeParse: (v: unknown) => { readonly success: boolean; readonly data?: T } }): readonly T[] => rows.flatMap((r) => { const got = shape.safeParse(r); return got.success && got.data !== undefined ? [got.data] : []; });
const answers = (m: Mounted): readonly z.infer<typeof answerShape>[] => parsed(askedFor(m, 'question.answer'), answerShape);
const turns = (m: Mounted): readonly z.infer<typeof turnShape>[] => parsed(askedFor(m, 'turn.run'), turnShape);
const said = (m: Mounted): string => m.frame().join('\n');
const list = (label: string, rows: readonly unknown[]): string => `${label} ${rows.length === 0 ? '(none)' : rows.map((r) => JSON.stringify(r)).join(' · ')}`;

// ── 1. the keys: a card that has been answered holds nothing ────────────────────────────────────────────────

const theKeysAreYours = (): Saw => {
  const m = mount();
  emitted(m, HANDOVER);
  m.term.feed('1');
  m.app.flush();
  // The daemon has not said `question.answered` yet — it is still writing it. This is the whole window.
  m.term.feed('2');
  m.app.flush();
  const words = mount();
  emitted(words, WORDS);
  words.term.feed('x');
  words.app.flush();
  words.term.feed('\r');
  words.app.flush();
  return {
    saw: [list('handover, after `1` then `2`:', answers(m)), list('words card, after `x` ⏎:', answers(words)), `the handover still drawn: ${String(said(m).includes(LATER))}`, `the words card still drawn: ${String(said(words).includes('Before task #62 starts'))}`].join('\n'),
    checks: [
      ['the answer went as it always did', answers(m)[0]?.answer === ON],
      ['no card is answered twice: the next key is not a second answer', answers(m).length === 1],
      ['…and the card is off the screen the moment its answer goes, not a round trip later', !said(m).includes(LATER)],
      ['a card that takes words closes on its answer too', answers(words).length === 1 && answers(words)[0]?.answer === 'x'],
      ['…and stops asking', !said(words).includes('Before task #62 starts')],
    ],
  };
};

// ── 2. the line: what you type next is the work it says it is ───────────────────────────────────────────────

const theLineIsWork = (): Saw => {
  const m = mount();
  emitted(m, HANDOVER);
  m.term.feed('\r');
  m.app.flush();
  hand(m, BRIEF);
  const words = mount();
  emitted(words, WORDS);
  hand(words, STORE);
  hand(words, NEXT);
  return {
    saw: [list('after the handover:', turns(m)), list('after the words card:', turns(words)), list('answers to the words card:', answers(words)), `echoed in the conversation: ${String(said(words).includes(NEXT))}`].join('\n'),
    checks: [
      ['a line typed after the handover is filed as work', turns(m).length === 1],
      ['…with every character of it, the first one included', turns(m)[0]?.input === BRIEF],
      ['…and the card was answered once, by the key that answered it', answers(m).length === 1],
      ['the task line after a words card is a task, not a second answer — the row itself', turns(words)[0]?.input === NEXT],
      ['…and it is in the conversation, which is the half a developer can see', said(words).includes(NEXT)],
    ],
  };
};

// ── 3. the way back: a refusal is not a drop either ─────────────────────────────────────────────────────────

const theWayBack = async (): Promise<Saw> => {
  const m = mountRefusing('question.answer', REFUSED);
  emitted(m, WORDS);
  hand(m, STORE);
  await settle();
  m.app.flush();
  const refused = said(m);
  const kept = mount();
  emitted(kept, PERMISSION);
  kept.term.feed('n');
  kept.term.feed('\r');
  kept.app.flush();
  emitted(kept, { type: 'question.answered', questionId: 'p1', answer: 'deny', seq: 2, at: 2, repo: '' });
  return {
    saw: [`the refused answer: ${JSON.stringify(answers(m)[0] ?? null)}`, `the card is back: ${String(refused.includes('Before task #62 starts'))}`, `the reason is said: ${String(refused.includes(REFUSED_SAID))}`, `the refusal's row: ${String(said(kept).includes('rm -rf build'))}`].join('\n'),
    checks: [
      ['a refused answer puts its card back, where it stood', refused.includes('Before task #62 starts')],
      ['…and the reason is in the conversation, never silence', refused.includes(REFUSED_SAID)],
      ['the daemon\'s own event still settles a card this client closed', !said(kept).includes('Yes, once')],
      ['…so a permission you refused still leaves its row in the fail ink', said(kept).includes('rm -rf build')],
    ],
  };
};


/** The three readings, in the order the set lists them: the keys, the line, and the way back. */
export const READINGS: readonly (readonly [string, string, () => Saw | Promise<Saw>])[] = [
  ['e144-01 the keys are the composer\u2019s again', 'the card after its answer', theKeysAreYours],
  ['e144-02 the line typed next is filed as work', 'the line after the answer', theLineIsWork],
  ['e144-03 a refusal brings the card back', 'the answer the daemon refused', theWayBack],
];
