// A card at a person's terminal (row 41, the shell half). `briefy say --wait` stopped at every card with "say the
// line again with the answer in it", which answers no permission card at all. Where stdin and stdout are both a
// terminal a person is there, and the card is drawn for them as the room draws it — its rows, their labels and their
// keys, from the one card model (R7) — and read off the terminal one key at a time with the room's own keymap
// (`card-keys.ts answerFor`). A bare Enter answers nothing: a stray keystroke must never approve. A card that takes
// words opens a line on its words key, and a secret card's words are echoed as dots. Nothing here is reached by a
// program: `--json` is a program's, and so is any stream that is not a terminal — a card is the person's word, and
// an agent answering one would be the agent approving its own push (`mcp.ts`).
import { CARD_HERE, pickedSaid } from '../core/card-words.js';
import { createDecoder, type Input } from '../engine/input.js';
import { rawRead, type TermIo } from '../engine/terminal.js';
import { answerFor, opensWords, sendsTicked } from '../ui/card-keys.js';
import { toggled, walkable, type CardChoice } from '../ui/card-model.js';
import { OPTION_DIGITS } from '../ui/keys.js';
import { repoCalled } from '../ui/repo-name.js';
import type { Question } from '../ui/state.js';

/** Who asks: the task by its number, or briefy itself. */
export const askerOf = (q: Question): string => (q.taskId === undefined ? 'briefy' : `#${q.taskId}`);

const askedBy = (q: Question): string => `${askerOf(q)}${q.repo === undefined ? '' : ` in ${repoCalled(q.repo)}`} ${q.kind === 'permission' ? 'is asking' : 'asks'}: ${q.text}`;

/** The words row's own sentence, and what Enter does there. */
const wordsPrompt = (q: Question): string => `${walkable(q).find((c) => c.words === true)?.label ?? 'Type your answer'} — Enter sends it`;

/** A row's letter where it has one of its own; its digit is drawn beside it either way. */
const letterOf = (c: CardChoice): string => (c.key === '' || OPTION_DIGITS.includes(c.key) ? ' ' : c.key);

/** The card as the room draws it, for a terminal: who asks and what, each row with its digit, its letter and its
 *  label — and what that answer costs, where the card says — then what to press. A card that takes words alone
 *  opens on its line. */
export const cardLines = (q: Question): string => {
  if (q.options.length === 0) return `${askedBy(q)}\n${wordsPrompt(q)}\n> `;
  const rows = walkable(q).map((c, i) => `  ${OPTION_DIGITS[i] ?? ' '} ${letterOf(c)}  ${c.label}${c.cost === undefined ? '' : ` — ${c.cost}`}`);
  return `${askedBy(q)}\n${rows.join('\n')}\n${q.several === true ? 'more than one can be right: a number ticks or unticks its row, and Enter sends the ticked ones' : "press a row's number or letter (Enter alone does nothing)"} — ${q.here === true ? 'Briefy’s own window here can answer it too' : 'briefy and your phone can answer it too'}\n`;
};

/** A card where no person is at the terminal: what it asks, its answers, and where the person answers it — the room
 *  in that repo, or their phone. A shell cannot, and is not told to say the line again: no permission is answered so. */
export const cardElsewhere = (q: Question, cwd: string): string => [askedBy(q), ...q.options.map((o) => `  · ${o}`), q.here === true ? `${CARD_HERE}, in ${cwd}` : `the person answers it in briefy, in ${cwd}, or on their phone`].join('\n');

/** What a person did at the card: an answer, ^C, or nothing before the read was stopped. */
export type Took = { readonly answer: string; /** Each answer, on a card that takes several. */ readonly picked?: readonly string[] } | 'quit' | 'stopped';

/** The line open at a card that takes words, and what is typed in it. */
type Typing = { on: boolean; text: string; ticked: readonly string[] };
type Key = Extract<Input, { kind: 'key' }>;

/** What is typed, echoed — as dots on a secret card, as the room's composer echoes one (`cockpit-talk.ts`). */
const typed = (io: TermIo, q: Question, t: Typing, text: string): null => {
  t.text += text;
  io.stdout.write(q.secret === true ? '•'.repeat(text.length) : text);
  return null;
};

/** One character back, as the room's editor takes one (`editor.ts backspace`). */
const erased = (io: TermIo, t: Typing): null => {
  if (t.text !== '') {
    t.text = t.text.slice(0, -1);
    io.stdout.write('\b \b');
  }
  return null;
};

/** What goes to the card: the words or the option — on a card that takes several, all that is ticked and any words. */
const sends = (q: Question, t: Typing, words: readonly string[]): Took | null => {
  if (q.several !== true) return words[0] === undefined ? null : { answer: words[0] };
  const picked = [...q.options.filter((o) => t.ticked.includes(o)), ...words];
  return picked.length === 0 ? null : { answer: pickedSaid(picked), picked };
};

/** An option ticked or unticked, and what is ticked now said under the card. */
const ticks = (io: TermIo, q: Question, t: Typing, option: string): null => {
  t.ticked = toggled(t.ticked, option);
  io.stdout.write(`ticked: ${t.ticked.length === 0 ? 'nothing' : pickedSaid(q.options.filter((o) => t.ticked.includes(o)))}\r\n`);
  return null;
};

/** A key while the line is open: Enter sends what is typed — never nothing — and Backspace takes a character back. */
const onLine = (io: TermIo, q: Question, t: Typing, k: Key): Took | null => {
  if (k.key.return) return t.text.trim() === '' ? null : sends(q, t, [t.text]);
  if (k.key.backspace || k.key.delete) return erased(io, t);
  return k.key.ctrl || k.key.meta || k.input === '' ? null : typed(io, q, t, k.input);
};

const given = (io: TermIo, q: Question, t: Typing, answer: string): Took | null => (q.several === true ? ticks(io, q, t, answer) : { answer });

/** A key at the card's rows: a row's own letter or digit answers it; the words key opens the line. Raw mode ends no
 *  line itself, so the line opened is started with a return of its own. */
const pressed = (io: TermIo, q: Question, t: Typing, k: Key): Took | null => {
  if (k.key.return || sendsTicked(q, k.input)) return sends(q, t, []);
  if (k.key.ctrl || k.key.meta || k.input === '') return null;
  if (opensWords(q, k.input)) {
    t.on = true;
    io.stdout.write(`\r\n${wordsPrompt(q)}\r\n> `);
    return null;
  }
  const answer = answerFor(q, k.input);
  return answer === null ? null : given(io, q, t, answer);
};

const took = (io: TermIo, q: Question, t: Typing, i: Input): Took | null => {
  if (i.kind === 'paste') return t.on ? typed(io, q, t, i.text.replace(/[\r\n]+/gu, ' ')) : null;
  if (i.kind !== 'key') return null;
  if (i.key.ctrl && i.input === 'c') return 'quit';
  return t.on ? onLine(io, q, t, i) : pressed(io, q, t, i);
};

/** The person's answer, read off the terminal in raw mode until a key settles it, ^C leaves, or `stop` comes (the
 *  card went elsewhere, the socket went, the clock ran out). Every way out hands the terminal back as it was found. A
 *  lone Esc is a key of its own here, never the start of one still coming: a terminal hands a keypress over whole. */
export const readCard = (io: TermIo, q: Question, stop: Promise<unknown>): Promise<Took> =>
  new Promise((resolve) => {
    const decoder = createDecoder();
    const t: Typing = { on: q.options.length === 0, text: '', ticked: [] };
    let done = false;
    const finish = (how: Took): void => {
      if (done) return;
      done = true;
      release();
      if (t.on) io.stdout.write('\n');
      resolve(how);
    };
    const release = rawRead(io.stdin, (text) => {
      for (const i of [...decoder.feed(text), ...decoder.flush()]) {
        const how = took(io, q, t, i);
        if (how !== null) {
          finish(how);
          return;
        }
      }
    });
    void stop.then(() => {
      finish('stopped');
    });
  });
