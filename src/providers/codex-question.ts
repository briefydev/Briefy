// Codex's own question to the user, answered on Briefy's card: one card a question, one after another, each answer handed
// back under the question's id. Codex words what is handed back as the user's, so a question nobody answered is left out,
// and the thread is told why.
import { z } from 'zod';
import { err, type Result } from '../core/result.js';
import { wordsOf } from './claude-question.js';
import type { OwnDoor } from './types.js';

const option = z.object({ label: z.string(), description: z.string().default('') });
const question = z.object({ id: z.string(), header: z.string().default(''), question: z.string(), isOther: z.boolean().default(false), isSecret: z.boolean().default(false), options: z.array(option).nullish() });
type Question = z.infer<typeof question>;
const asked = z.object({ questions: z.array(question).min(1) });

const asksIt = async (own: OwnDoor, q: Question, labels: readonly string[]): Promise<Result<string, string>> => {
  const words = wordsOf({ ...q, options: (q.options ?? []).map((o) => ({ ...o, preview: '' })) });
  return await (q.isSecret ? own.secret?.(words) : own.question?.(words, labels)) ?? err('no card could ask it');
};
const answerTo = async (own: OwnDoor, q: Question): Promise<Result<string, string>> => {
  const labels = (q.options ?? []).map((o) => o.label), said = await asksIt(own, q, labels);
  if (!said.ok || q.isSecret || q.isOther || labels.length === 0 || labels.includes(said.value)) return said;
  return err(`the user answered in words, where Codex takes one of its choices alone: ${said.value}`);
};

/** The reply to `item/tool/requestUserInput`, or null where it holds no question. The first one with no answer is the last
 *  one asked: the user has let them go. */
export const questioned = async (own: OwnDoor, params: Readonly<Record<string, unknown>>, tell: (why: string) => Promise<void>): Promise<Readonly<Record<string, unknown>> | null> => {
  const given = asked.safeParse(params).data;
  if (given === undefined) return null;
  const answers: Record<string, { readonly answers: readonly string[] }> = {};
  for (const q of given.questions) {
    const said = await answerTo(own, q);
    if (!said.ok) { await tell(`"${q.question}" has no answer: ${said.error}`); break; }
    answers[q.id] = { answers: [said.value] };
  }
  return { answers };
};
