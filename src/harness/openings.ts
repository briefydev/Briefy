// The mode fork (M16 16.3). A thin line always leaves things open — which part of the repo, what counts as done
// — and there are only ever two honest things to do with an open question: ask it, or answer it and say that you
// did. Briefy answers it and says so.
//
// On every dial, plan and manual included (the owner, 2026-11-30: no card for starting asked-for work), they are
// answered — from what the line says, from the repo card, from memory — and written on the row as `assumed X`, so
// the developer can see the assumption and correct it with `/tell` rather than discover it in a diff.
//
// Deterministic on purpose. 16.2's model call will be able to find better openings than these; the sink it
// pours them into is this one, and it is worth having before the model does.
import type { Intent } from '../core/intent.js';
import { SPEC_ROW, specPhaseOf } from '../core/words.js';

export type Opening = {
  /** What is unclear, in the words the developer would ask it. */
  readonly question: string;
  /** What will be assumed if nobody answers — never empty: an assumption the system cannot state is one it
   *  should not be making. */
  readonly assumption: string;
};

/** The done-when a mode falls back to when the developer typed none. Compared by value rather than tracked by a
 *  flag, so `compileIntent` stays the single place that knows the defaults. */
const wasDefaulted = (intent: Intent, defaults: readonly string[]): boolean => intent.doneWhen.length === defaults.length && intent.doneWhen.every((d, i) => d === defaults[i]);

/** What this line leaves open. Empty is a real answer, and it is the *common* one: a developer who typed either
 *  a constraint or a done-when has said what they mean, and telling them the defaults they already know is a
 *  toll booth, not help. Only a line that says neither is thin enough to be worth a question.
 *
 *  There used to be a second opening — "which part of the repo?" — answered from the project card. An R20
 *  review measured what that actually produced on this repo: two of the three "areas" it named were npm
 *  dependency *scopes* scraped out of the card, presented to the developer as "the repo's answer, not a guess".
 *  It was neither — and it put a package's name on a user-facing row through a path nothing in `src/workers` or
 *  `src/providers` owns (R18). The question needs the paths a brief *structurally* names (16.1's frame); until that
 *  exists, not asking is the honest option.
 *
 *  `kind`: what the task's kind was assumed to be, where its line reads two ways (`intent.ts kindAssumed`). That one is
 *  asked of a line however much else it says: a task that may not change code ends done with nothing fixed. */
export const openingsOf = (intent: Intent, o: { readonly defaults: readonly string[]; readonly kind?: string | null }): readonly Opening[] => {
  const thin = intent.constraints.length === 0 && wasDefaulted(intent, o.defaults);
  const kind = o.kind === undefined || o.kind === null ? [] : [{ question: 'change code, or only read and report?', assumption: o.kind }];
  return [...kind, ...(thin ? [{ question: 'what counts as done?', assumption: intent.doneWhen.join(' · ') }] : [])];
};

/** The row's own sentence: short, and every assumption in it, because an assumption nobody reads is one nobody
 *  can correct. */
const ASSUMED = 'assumed ';
export const assumedLine = (open: readonly Opening[]): string => `${ASSUMED}${open.map((o) => o.assumption).join(' · ')}`;

/** Whether a row's line says what was assumed: its whole line at filing, or kept after the spec's step once the task
 *  is starting (row 59) — the step took the row over within a millisecond, and the assumption went with it. */
export const saysAssumed = (line: string): boolean => {
  // The spec's phase, where one is said, stands between the step and the assumption (S205).
  const phase = specPhaseOf(line);
  return line.startsWith(ASSUMED) || line.startsWith(`${SPEC_ROW} · ${phase === '' ? '' : `${phase} · `}${ASSUMED}`);
};

/** **The one card work the chat chose still waits on** (the owner, 2026-11-30): its worker bills a key per call, so it
 *  starts only from your answer. What it costs first, then the brief as it will run — the task, what done means, its
 *  limits — **each item on its own line** under its label (the owner, 2026-10-14: joined with `·` the card read as one
 *  dense block); a long one wraps under its own words (`dialog.ts about`). */
export const paidCard = (id: string, brief: { readonly task: string; readonly doneWhen: readonly string[]; readonly constraints: readonly string[] }): string =>
  [`#${id} runs on your API key, which is paid per call.`, brief.task, ...listed('Done when:', brief.doneWhen), ...listed('Limits:', brief.constraints), 'Start it?'].join('\n');

/** A label, then each of its items on a line of its own; nothing at all for none. */
const listed = (label: string, items: readonly string[]): readonly string[] => (items.length === 0 ? [] : [label, ...items.map((item) => `· ${item}`)]);

/** The end of every started task's ack: the one command that always stops it (the owner, 2026-11-30 — no start card). */
export const stopsIt = (id: string): string => `/kill ${id} stops it`;
