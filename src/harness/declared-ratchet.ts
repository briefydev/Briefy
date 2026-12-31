// **A worker may tighten the repo's declaration, never loosen it on its own**, nor give a project its first checks.
//
// `.briefy.json` is the team's gate (`checks.ts`): its checks, rules (`ask`), limits, worker weight, landing and
// attribution. A task's gate reads it at its base, but a plain merge would carry a worker's edit into the developer's
// branch without a word, and it would govern every task after. So a merge reads which way the branch moved it
// (`ratchetOf`): tighter lands and is named; looser, or first checks nobody asked for, still merges the work while the
// developer's file goes back (`putBack`) and a card offers the worker's (`core/declared-keep.ts`, `declared-offer.ts`).
import type { Moved } from '../core/declared-keep.js';
import { DEFAULT_LIMITS, WRITABLE } from '../core/limits.js';
import { valueOr, type Result } from '../core/result.js';
import { DECLARATION, declarationOf, type Declaration } from './checks.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** One side of the comparison: a declaration, or one that does not read. A repo with no file reads as a declaration of
 *  no checks — what its tasks are held to — so a worker writing the first file adds each check it names. */
type Side = Declaration | 'malformed';

/** Which way a change moved the declaration, each move in words: `adds the check 'e2e'`; `first` where it declares the first checks. */
export type Ratchet = Moved;

type NamedCheck = { readonly name: string };

/** The first check of each name: what a search of the list by name finds. Looked up, not searched for each check (row
 *  41): two lists searched one against the other cost the square of a declaration a worker wrote. */
const byName = <C extends NamedCheck>(checks: readonly C[]): ReadonlyMap<string, C> => new Map([...checks].reverse().map((c) => [c.name, c]));

const addedNames = (was: readonly NamedCheck[], now: readonly NamedCheck[]): readonly string[] => {
  const had = new Set(was.map((c) => c.name));
  return now.filter((c) => !had.has(c.name)).map((c) => c.name);
};

/** A check added is tighter; one removed, or whose command or verdict location changed, is not. */
const checksMoved = <C extends NamedCheck>(was: readonly C[], now: readonly C[], words: { readonly kind: string; readonly value: (c: C) => string }): Ratchet => {
  const has = byName(now);
  return {
    tighter: addedNames(was, now).map((name) => `adds the ${words.kind} '${name}'`),
    looser: was.flatMap((c) => {
      const to = has.get(c.name);
      if (to === undefined) return [`removes the ${words.kind} '${c.name}'`];
      const value = words.value(to);
      return value === words.value(c) ? [] : [`changes the ${words.kind} '${c.name}' to ${value}`];
    }),
  };
};

/** A rule added tells every agent more; one removed tells them less. Neither is read for what it says. */
const askMoved = (was: readonly string[], now: readonly string[]): Ratchet => {
  const [had, has] = [new Set(was), new Set(now)];
  return {
    tighter: now.filter((line) => !had.has(line)).map((line) => `adds the rule '${line}'`),
    looser: was.filter((line) => !has.has(line)).map((line) => `removes the rule '${line}'`),
  };
};

type LimitMove = { readonly name: string; readonly from: number; readonly to: number };
const saidAs = (verb: string) => (m: LimitMove): string => `${verb} ${m.name} from ${String(m.from)} to ${String(m.to)}`;

/** A limit left out is the default, so writing one moves it from the default, and dropping one moves it back. */
const limitsMoved = (was: Declaration['limits'], now: Declaration['limits']): Ratchet => {
  const moved = WRITABLE.flatMap((name): readonly LimitMove[] => {
    const from = was?.[name] ?? DEFAULT_LIMITS[name];
    const to = now?.[name] ?? DEFAULT_LIMITS[name];
    return from === to ? [] : [{ name, from, to }];
  });
  return { tighter: moved.filter((m) => m.to < m.from).map(saidAs('lowers')), looser: moved.filter((m) => m.to > m.from).map(saidAs('raises')) };
};

/** **A check is all it holds work to**, not its command alone: a `keeps` limit widened from 30 to 90 seconds, a minute
 *  cap raised or a scoped form added let less through as surely as a new `run` — compared, it was let land with no card.
 *  Said as the command, and what else it now holds, in the file's own words. */
const checkSaid = (c: Declaration['checks'][number]): string => {
  const held = Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'name' && k !== 'run'));
  const { run } = c;
  return Object.keys(held).length === 0 ? `run \`${run}\`` : `run \`${run}\` with ${JSON.stringify(held)}`;
};

/** Worker weight, landing and attribution: the team's words, with no tighter way. */
const WORDS = ['policy', 'merge', 'attribution'] as const;

/** **The one comparison** (R7): every move from `was` to `now`, sorted into the two ways. */
export const ratchetOf = (was: Side, now: Side): Ratchet => {
  if (was === 'malformed' || now === 'malformed') return { tighter: [], looser: [now === 'malformed' ? `leaves ${DECLARATION} unreadable` : `replaces a ${DECLARATION} that did not read`] };
  const words: Ratchet = { tighter: [], looser: WORDS.filter((k) => was[k] !== now[k]).map((k) => `changes ${k} from ${was[k] ?? '(unset)'} to ${now[k] ?? '(unset)'}`) };
  const slow = checksMoved(was.slowChecks ?? [], now.slowChecks ?? [], { kind: 'slow check', value: (c) => `read verdict \`${c.verdict}\`` });
  const checks = checksMoved(was.checks, now.checks, { kind: 'check', value: checkSaid });
  const moves = [checks, slow, askMoved(was.ask ?? [], now.ask ?? []), limitsMoved(was.limits, now.limits), words], counted = (d: Declaration): number => d.checks.length + (d.slowChecks ?? []).length;
  return { tighter: moves.flatMap((m) => m.tighter), looser: moves.flatMap((m) => m.looser), ...(counted(was) === 0 && counted(now) > 0 ? { first: true as const } : {}) };
};

const textAt = async (git: Git, repo: string, ref: string): Promise<string | null> => valueOr(await git(repo, ['show', `${ref}:${DECLARATION}`]), null);

const sideOf = (text: string | null): Side => (text === null ? { checks: [] } : (declarationOf(text) ?? 'malformed'));

/** Which way `to` moved the declaration `from` holds; null where the file is the same, or moved nowhere that counts. */
export const movedBetween = async (git: Git, repo: string, from: string, to: string): Promise<Ratchet | null> => {
  const [was, now] = await Promise.all([textAt(git, repo, from), textAt(git, repo, to)]);
  if (was === now) return null;
  const moved = ratchetOf(sideOf(was), sideOf(now));
  return moved.tighter.length + moved.looser.length === 0 ? null : moved;
};

/** The declaration `from` holds, put back into what is about to be committed in `cwd` — or taken out where `from`
 *  had none. */
export const putBack = async (git: Git, cwd: string, from: string): Promise<Result<string, string>> => {
  const had = await git(cwd, ['cat-file', '-e', `${from}:${DECLARATION}`]);
  return had.ok ? git(cwd, ['checkout', from, '--', DECLARATION]) : git(cwd, ['rm', '-q', '-f', '--', DECLARATION]);
};
