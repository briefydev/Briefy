// The installed CLI's own question tool, answered on Briefy's card: one card a question, one after another, and each
// answer handed back in the tool's own `answers`, so the model reads them as the CLI's own dialog would give them. The
// CLI words everything in `answers` as the user's, so a question nobody answered refuses the call instead: the model
// reads the refusal's message as it is, and its turn goes on.
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { OwnDoor } from './types.js';

export const QUESTION_TOOL = 'AskUserQuestion';

const option = z.object({ label: z.string(), description: z.string().default(''), preview: z.string().default('') });
const question = z.object({ question: z.string(), header: z.string().default(''), multiSelect: z.boolean().default(false), options: z.array(option).default([]) });
type Question = z.infer<typeof question>;
const given = z.object({ questions: z.array(question).min(1) });

/** The card draws its choices by their labels alone, so what each means, and its preview, stand in the card's words. */
export const wordsOf = (q: Pick<Question, 'question' | 'header' | 'options'>): string => {
  const meant = q.options.flatMap((o) => [...(o.description === '' ? [] : [`${o.label}: ${o.description}`]), ...(o.preview === '' ? [] : [`${o.label} looks like:\n${o.preview}`])]);
  return [q.header === '' ? q.question : `${q.header}: ${q.question}`, ...meant].join('\n');
};

/** Its card takes one choice: where the question allowed several, the model is told so beside the one taken. */
const answerTo = (q: Question, said: string): string =>
  q.multiSelect && q.options.some((o) => o.label === said) ? `${said} (the card takes one choice, so this is the only one they could pick; others may hold too)` : said;

/** What the model reads where a question went unanswered: each answer the person did give, then why the rest have none. */
const partly = (answers: Readonly<Record<string, string>>, unanswered: ReadonlyMap<string, readonly string[]>): string =>
  [
    ...Object.entries(answers).map(([q, said]) => `The user answered "${q}" with "${said}".`),
    ...[...unanswered].map(([why, asked]) => `${asked.map((q) => `"${q}"`).join(', ')}: ${why}`),
  ].join('\n');

export const answered = async (own: OwnDoor, input: Record<string, unknown>): Promise<PermissionResult> => {
  const asked = given.safeParse(input);
  if (own.question === undefined || !asked.success) return { behavior: 'deny', message: 'this question could not be put on a card: ask it in your answer, in one short line' };
  const answers: Record<string, string> = {};
  const unanswered = new Map<string, readonly string[]>();
  for (const q of asked.data.questions) {
    const said = await own.question(wordsOf(q), q.options.map((o) => o.label));
    if (said.ok) answers[q.question] = answerTo(q, said.value);
    else unanswered.set(said.error, [...(unanswered.get(said.error) ?? []), q.question]);
  }
  if (unanswered.size > 0) return { behavior: 'deny', message: partly(answers, unanswered) };
  return { behavior: 'allow', updatedInput: { ...input, answers } };
};
