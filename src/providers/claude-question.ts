// The installed CLI's own question tool, answered on Briefy's card: one card a question, one after another, and each
// answer handed back in the tool's own `answers`, so the model reads them as the CLI's own dialog would give them.
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { wordsSaid } from '../tools/ask_user.js';
import type { OwnDoor } from './types.js';

export const QUESTION_TOOL = 'AskUserQuestion';

const option = z.object({ label: z.string(), description: z.string().default(''), preview: z.string().default('') });
const question = z.object({ question: z.string(), header: z.string().default(''), multiSelect: z.boolean().default(false), options: z.array(option).default([]) });
type Question = z.infer<typeof question>;
const given = z.object({ questions: z.array(question).min(1) });

/** The card draws its choices by their labels alone, so what each means, and its preview, stand in the card's words. */
const wordsOf = (q: Question): string => {
  const meant = q.options.flatMap((o) => [...(o.description === '' ? [] : [`${o.label}: ${o.description}`]), ...(o.preview === '' ? [] : [`${o.label} looks like:\n${o.preview}`])]);
  return [q.header === '' ? q.question : `${q.header}: ${q.question}`, ...meant].join('\n');
};

/** Its card takes one choice: where the question allowed several, the model is told so beside the one taken. */
const answerTo = (q: Question, said: string): string =>
  q.multiSelect && q.options.some((o) => o.label === said) ? `${said} (the card takes one choice, so this is the only one they could pick; others may hold too)` : said;

export const answered = async (own: OwnDoor, input: Record<string, unknown>): Promise<PermissionResult> => {
  const asked = given.safeParse(input);
  if (own.question === undefined || !asked.success) return { behavior: 'deny', message: 'this question could not be put on a card: ask it in your answer, in one short line' };
  const answers: Record<string, string> = {};
  for (const q of asked.data.questions) answers[q.question] = answerTo(q, wordsSaid(await own.question(wordsOf(q), q.options.map((o) => o.label))));
  return { behavior: 'allow', updatedInput: { ...input, answers } };
};
