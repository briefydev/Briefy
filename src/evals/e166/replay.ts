// E166's replay of your own past (task row 96): every line you typed at your agents since a day, read off their own
// files (`workers/past-turns.ts`), each with the answer it followed — and at a spread of those moments, the guess is
// made from everything before it, exactly as the composer's would be, and judged blind against the line you really
// typed. On demand and on this machine only (`BRIEFY_E166_PAST=<days>`): nothing read leaves it but the prompts the
// guess and the judge are put to, on your own login.
import { paths } from '../../core/paths.js';
import { guessed } from '../../harness/suggest.js';
import type { Past, Spot } from '../../harness/suggest-past.js';
import type { Once } from '../../harness/answerer.js';
import { pastHomes, pastTurns, type PastTurn } from '../../workers/past-turns.js';

const DAY_MS = 86_400_000;
const KEPT = 2000;
const JUDGE_TOKENS = 20;
const JUDGE_MS = 60_000;
const ANSWER_CHARS = 1200;

const JUDGE = `You judge a guess at the next line a developer typed into the chat with their coding agent. Answer SAME if sending the guessed line would have made the agent do what their real line asked: the same request, the same target, nothing that matters missing or added. Wording may differ ("go ahead" = "yes do it"). Answer DIFFERENT otherwise, including when the real line adds a request, a correction, a question or a detail the guess lacks. Reply with one word: SAME or DIFFERENT.`;

export type Moment = { readonly said: string; readonly next: string; readonly past: Past };

/** The moments to replay: every turn with an answer before it, the past at each one everything before it — your lines
 *  and what you typed after each answer, the newest `KEPT` of each as the composer keeps them — `n` spread evenly. */
export const momentsOf = (turns: readonly PastTurn[], n: number): readonly Moment[] => {
  const sorted = [...turns].sort((a, b) => a.at - b.at);
  const lines: string[] = [];
  const spots: Spot[] = [];
  const all: Moment[] = [];
  for (const t of sorted) {
    const said = t.said ?? '';
    if (said !== '') all.push({ said, next: t.next, past: { lines: lines.slice(-KEPT), spots: spots.slice(-KEPT), said, open: null } });
    lines.push(t.next);
    if (said !== '') spots.push({ said, next: t.next });
  }
  const step = Math.max(1, all.length / n);
  return Array.from({ length: Math.min(n, all.length) }, (_, i) => all[Math.floor(i * step)]).filter((m): m is Moment => m !== undefined);
};

/** Your past since `days` ago, from every home this machine keeps one in. */
export const yourPast = async (days: number): Promise<readonly PastTurn[]> => (await pastTurns(await pastHomes(process.env, paths.home), Date.now() - days * DAY_MS, { said: true })).turns;

export type Replayed = { readonly shown: boolean; readonly right: boolean; readonly line: string; readonly confidence: number; readonly next: string };

/** One moment guessed as the composer would, and — where a line came back — judged against what you really typed. */
export const replayed = async (door: Once, m: Moment): Promise<Replayed> => {
  const g = await guessed(door, { past: m.past, said: m.said, board: '' });
  const line = g?.fits === true ? g.line : '';
  const verdict = line === '' ? null : await door(`${JUDGE}\n\nThe agent's answer ended:\n<<<\n${m.said.slice(-ANSWER_CHARS)}\n>>>\n\nGuessed line: ${line}\nWhat they really typed: ${m.next}\n\nVerdict?`, JUDGE_TOKENS, JUDGE_MS);
  const right = verdict?.ok === true && verdict.value.trim().toUpperCase().startsWith('SAME');
  return { shown: line !== '' && g?.sure === true, right, line, confidence: g?.confidence ?? 0, next: m.next };
};
