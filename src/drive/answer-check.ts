// Whether a reached goal's answer is true: the page proves that the goal ended, not that each fact told of it is right. The
// conversation that gave the answer is asked once more, against what it was shown. An objection counts only by words that
// stand there, so the model cannot send a right answer back on a guess.
import { z } from 'zod';
import { objectIn } from '../core/json.js';
import type { Ask } from './drive.js';
import type { Receipt } from './hands.js';
import type { Done } from './move.js';

const QUESTION = [
  'The goal is over: take no step. Before the answer goes to the user, check it against what the pages and your code gave you in this conversation. Another program may have changed the answer, so read it as if someone else wrote it.',
  'The goal: {{GOAL}}',
  'The answer: {{ANSWER}}',
  'Give your verdict as JSON: {"asks": ["…"], "wrong": [{"ask": <number>, "fact": "…", "quote": "…"}], "unseen": [{"ask": <number>, "fact": "…"}]}',
  '- "asks": from the goal alone, each thing it asks of the result, two to six words each: a limit, a feature, "cheapest", each thing to be told.',
  '- "wrong": facts of the answer that something in this conversation contradicts, with the words that do, copied exactly into "quote". For "cheapest", "first" and the like, that is a better entry which meets everything asked and which the answer does not explain.',
  '- "unseen": facts of the answer, or things asked, that nothing in this conversation shows. A list you saw only a part of does not show which entry is the cheapest, unless it is sorted by what was asked.',
  '- "ask": the number in "asks" that the fact answers, counted from 1, or 0 for a fact told beside them.',
  'Both lists are empty when all is borne out. Another wording, language, unit or rounding is no fault. Do not guess at what might be wrong.',
  'Answer with "steps": [] and that JSON, as text, in "stuck".',
].join('\n');

const answered = ({ kind }: Ask, { answer, holds }: Done): string => (kind === 'check' ? `The claim ${holds === true ? 'holds' : 'does not hold'}. ${answer}` : answer);
/** A function each, as a `$` in the page's words means something to `replace`. */
export const answerAsked = (ask: Ask, done: Done): string => QUESTION.replace('{{GOAL}}', () => ask.goal).replace('{{ANSWER}}', () => answered(ask, done));

const said = z.object({ ask: z.number().int(), fact: z.string() });
const verdict = z.object({ asks: z.array(z.string()), wrong: z.array(said.extend({ quote: z.string() })), unseen: z.array(said) });

/** Without the quotes and escapes that stand around the same words in code's answer and in the model's JSON. */
const flat = (text: string): string => text.replace(/\\[nrt]/gu, ' ').replace(/[\\"]/gu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase();

/** `wrong`: what the goal asked and the page contradicts; '' for nothing. `notes`: what the caller is told beside the answer. */
type Checked = { readonly wrong: string; readonly notes: readonly string[] };
export type AnswerCheck = {
  /** Rows the model was shown, a change with its mark. */
  readonly showed: (rows: readonly string[]) => void;
  /** The model's verdict read against those rows and what `made` answered; null for none that can be read. */
  readonly read: (text: string, made: readonly Receipt[]) => Checked | null;
};
export const answerCheck = (): AnswerCheck => {
  const shown: string[] = [];
  return {
    showed: (rows) => { shown.push(...rows); },
    read: (text, made) => {
      const got = verdict.safeParse(objectIn(text));
      if (!got.success) return null;
      const { asks, wrong, unseen } = got.data, heard = flat([...shown, ...made.flatMap((r) => [r.said ?? '', r.note ?? '', ...r.events.map((e) => JSON.stringify(e))])].join(' '));
      // Each line by itself: the rows a quote takes together need not have stood next to each other.
      const stands = ({ quote }: { readonly quote: string }): boolean => {
        const quoted = quote.split(/\\n|\n/u).map(flat).filter((line) => line !== '');
        return quoted.length > 0 && quoted.every((line) => heard.includes(line));
      };
      const asked = ({ ask }: { readonly ask: number }): boolean => ask > 0 && ask <= asks.length;
      const against = ({ fact, quote }: { readonly fact: string; readonly quote: string }): string => `${fact}, but the page says ${JSON.stringify(quote)}`;
      return {
        wrong: wrong.filter((w) => stands(w) && asked(w)).map(against).join('; '),
        notes: [...wrong.filter((w) => stands(w) && !asked(w)).map((w) => `Not so: ${against(w)}`), ...[...wrong.filter((w) => !stands(w)), ...unseen].map(({ fact }) => `Not checked: ${fact}`)],
      };
    },
  };
};
