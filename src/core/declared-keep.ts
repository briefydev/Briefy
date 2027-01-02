// **What a landing does with the checks a branch brings to `.briefy.json`**, decided from structured facts alone: the
// ratchet's moves, the task's origin, what else the branch changed and the project's kept answer. The git side, which
// reads those facts and puts a kept file back, is `harness/declared-ratchet.ts` and `harness/declared-offer.ts`.
import { access } from 'node:fs/promises';
import { DECLARATION, type Declaration, type DeclaredCheck } from './prefer.js';
import type { Result } from './result.js';
import { refusedSaid } from './sentences.js';

/** Where an offer's question is kept, one ref per task, at the worker's commit (`harness/declared-offer.ts`). */
export const OFFERS = 'refs/briefy/declared/';
/** **The project's answer to first checks**: set by "leave it" on a first offer, cleared by "take it" or a landed
 *  `/checks` task. Outside `OFFERS`, so it is never asked as a question. */
export const KEPT_NO = 'refs/briefy/declared-no';
/** Where a first offer kept out behind a card already asking stays readable: a replay rewrites its branch. */
export const keptAt = (id: string): string => `refs/briefy/declared-kept/${id}`;

/** The ref of a task the user filed with `/checks` at their own terminal: proving its checks is its whole job. */
export const ASKED_CHECKS = '/checks';

/** Which way a branch moved the declaration (`declared-ratchet.ts ratchetOf`); `first`: the fork declared no gating
 *  checks and no slow checks, and the branch declares some. `builds`: the files the branch's checks keep, where it is first. */
export type Moved = { readonly tighter: readonly string[]; readonly looser: readonly string[]; readonly first?: true; readonly builds?: readonly string[] };

/** **A check that keeps files builds the work** (a film, a workbook, a deck: `prefer.ts keeps`), and is no gate a
 *  project chose: it never counts as a project's checks, and lands with the work that needs it. */
export const builds = (c: Pick<DeclaredCheck, 'keeps'>): boolean => c.keeps !== undefined;
/** The gating checks a declaration holds: its checks that build nothing, and its slow checks. */
/** A declaration as far as what gates is read of it. */
type Gates = { readonly checks: readonly DeclaredCheck[]; readonly slowChecks?: readonly unknown[] | undefined };
const gating = (d: Gates): number => d.checks.filter((c) => !builds(c)).length + (d.slowChecks ?? []).length;
/** Whether a declaration gates work at all: a project with none is one whose first checks are asked about. */
export const gatesSome = (d: Gates): boolean => gating(d) > 0;
/** Whether `now` brings a project its first gating checks, and the files its checks keep, for the card to name. */
export const firstOf = (was: Pick<Declaration, 'checks' | 'slowChecks'>, now: Pick<Declaration, 'checks' | 'slowChecks'>): Pick<Moved, 'first' | 'builds'> => {
  const files = now.checks.flatMap((c) => (c.keeps ?? []).map((k) => (typeof k === 'string' ? k : k.file)));
  return gating(was) === 0 && gating(now) > 0 ? { first: true, ...(files.length > 0 ? { builds: files } : {}) } : {};
};

/** `asked`: a `/checks` task typed here. `alone`: the branch changed nothing but the declaration, or the user drove the
 *  work in a tab, so the file is the work and is never dropped without a card. `no`: the project's kept answer to first
 *  checks. `pending`: a card about first checks already waits. */
export type KeepBy = { readonly asked: boolean; readonly alone: boolean; readonly no: boolean; readonly pending: boolean };

/** `land`: the file lands with the work. `ask`: yours is kept and a card asks. `kept-no` and `pending`: yours is kept and
 *  nothing more is asked, for the reason each names. */
export type Keep = 'land' | 'ask' | 'kept-no' | 'pending';

const firstKept = (by: KeepBy): Keep => {
  if (by.alone) return 'ask';
  if (by.no) return 'kept-no';
  return by.pending ? 'pending' : 'ask';
};

export const keepOf = (moved: Moved | null, by: KeepBy): Keep => {
  if (moved === null) return 'land';
  if (moved.looser.length > 0) return 'ask';
  return moved.first === true && !by.asked ? firstKept(by) : 'land';
};

/** What `/checks` adds while the project's no is kept, so nobody wonders why nothing asks. */
export const NO_KEPT_SAID = 'you chose to keep this project without checks: a worker\'s first checks are kept out and not asked about; /checks ci adds them';

/** Whether a row was filed by `/checks` at the user's own terminal. */
export const askedChecks = (origin: { readonly kind: string; readonly ref: string } | undefined): boolean => origin?.kind === 'command' && origin.ref === ASKED_CHECKS;

/** What a no to first checks costs besides them: the build of the files the same file keeps. */
const buildSaid = (moved: Moved): string => (moved.builds === undefined || moved.builds.length === 0 ? '' : `; the same file holds the build of ${moved.builds.join(', ')}, which stays out with them`);

const LINES: Readonly<Record<Exclude<Keep, 'land'>, (moves: string, id: string) => string>> = {
  ask: (moves) => `kept your ${DECLARATION} — the worker's version ${moves}; a card asks whether to take it`,
  'kept-no': (moves) => `kept this project without checks, as you chose — the worker's version ${moves}; /checks ci adds them`,
  pending: (moves, id) => `kept your ${DECLARATION} — the worker's version ${moves}; a card about this project's first checks already asks, and this one stays readable: git show ${keptAt(id)}:${DECLARATION}`,
};

/** The merge line's word on the declaration: what tightened, or that yours was kept, why, and what the worker's would have done. */
export const keptLine = (moved: Moved | null, keep: Keep, id: string): string => {
  if (moved === null) return '';
  return keep === 'land' ? `${DECLARATION} tightened: ${moved.tighter.join(', ')}` : `${LINES[keep]([...moved.looser, ...moved.tighter].join(', '), id)}${buildSaid(moved)}`;
};

/** The card's question and what each answer does, worded when it is asked: `first` judged against your file as it is then. */
export const offerWords = (id: string, moved: Moved): { readonly question: string; readonly take: string; readonly leave: string } => {
  const moves = [...moved.looser, ...moved.tighter].join(', ');
  return moved.first === true
    ? {
        question: `#${id}'s worker added this project's first checks to ${DECLARATION}: its version ${moves}. They were not landed; the rest of the work was. Take them?`,
        take: `writes the worker's ${DECLARATION} and commits it on your branch: every task here must then pass these checks`,
        leave: `this project stays without checks; Briefy does not ask again; /checks ci adds them${buildSaid(moved)}`,
      }
    : {
        question: `#${id}'s worker changed ${DECLARATION}, and a worker may tighten it but never loosen it on its own: its version ${moves}. Your ${DECLARATION} was kept and the rest of the work merged. Take the worker's version?`,
        take: `writes the worker's ${DECLARATION} and commits it on your branch`,
        leave: `your ${DECLARATION} stays as it is, and the worker's is dropped`,
      };
};

/** git in the repo the work lands in, and the ratchet's comparison of two commits (`harness/declared-ratchet.ts`). */
export type KeepReader = { readonly git: (args: readonly string[]) => Promise<Result<string, string>>; readonly moved: (from: string, to: string) => Promise<Moved | null> };

/** The project's no to checks taken away, where a `/checks` task landed or the worker's file was taken: '' where it went,
 *  else that it still stands, why, and the way to take it away. */
export const noCleared = async (git: KeepReader['git']): Promise<string> =>
  refusedSaid(await git(['update-ref', '-d', KEPT_NO]), (why) => `this project's no to checks still stands, so a first check file is not offered (${why}) — \`git update-ref -d ${KEPT_NO}\` takes it away`);

/** **The project's answer to first checks, read to be relied on**: `no` where the ref stands, `none` where git listed the
 *  refs and it was not among them, `unread` where git could not list them. A door that refuses on a kept no cannot read a
 *  failure as none. */
export const keptNoOf = async (git: KeepReader['git']): Promise<'no' | 'none' | 'unread'> => {
  const listed = await git(['for-each-ref', '--format=%(refname)', KEPT_NO]);
  if (!listed.ok) return 'unread';
  return listed.value.split('\n').includes(KEPT_NO) ? 'no' : 'none';
};

const firstPending = async (r: KeepReader): Promise<boolean> => {
  const listed = await r.git(['for-each-ref', '--format=%(refname)', OFFERS]);
  const refs = listed.ok ? listed.value.split('\n').filter((ref) => ref.startsWith(OFFERS)) : [];
  return (await Promise.all(refs.map((ref) => r.moved('HEAD', ref)))).some((m) => m?.first === true);
};

/** **What the landing does with the branch's declaration**, its facts read where it lands; it changes nothing. */
export const keepFor = async (r: KeepReader, row: { readonly branch: string; readonly origin?: { readonly kind: string; readonly ref: string } | undefined }): Promise<{ readonly moved: Moved | null; readonly keep: Keep }> => {
  const fork = await r.git(['merge-base', 'HEAD', row.branch]);
  const moved = fork.ok ? await r.moved(fork.value.trim(), row.branch) : null;
  // Your branch already holds the worker's file as it is: nothing to keep, ask or name.
  if (moved !== null && (await r.moved('HEAD', row.branch)) === null) return { moved: null, keep: 'land' };
  if (moved?.first !== true) return { moved, keep: keepOf(moved, { asked: false, alone: false, no: false, pending: false }) };
  const changed = await r.git(['diff', '--name-only', `HEAD...${row.branch}`]);
  const alone = row.origin?.kind === 'room' || (changed.ok && changed.value.trim() === DECLARATION);
  const [no, pending] = await Promise.all([r.git(['rev-parse', '-q', '--verify', KEPT_NO]), firstPending(r)]);
  return { moved, keep: keepOf(moved, { asked: askedChecks(row.origin), alone, no: no.ok, pending }) };
};

/** **Yours kept and the landing left your tree as it was**: nothing landed. A replay moved the branch itself, so it goes
 *  back to the worker's own tip (`was`), which `/diff` and the card read. `git` runs in the trial. The checkout that
 *  holds the branch (`holder`) moves with it, keeping any uncommitted work; with none, only the ref moves. */
export const leftAsWas = async (git: KeepReader['git'], o: { readonly keep: Keep; readonly made: string; readonly tip: string; readonly was: string; readonly branch: string; readonly replayed: boolean; readonly holder: string | null; readonly checkout: (cwd: string, args: readonly string[]) => Promise<unknown> }): Promise<boolean> => {
  const trees = o.keep === 'land' ? null : await git(['rev-parse', `${o.made}^{tree}`, `${o.tip}^{tree}`]);
  if (trees?.ok !== true || new Set(trees.value.trim().split('\n')).size !== 1) return false;
  if (!o.replayed) return true;
  const holder = o.holder !== null && (await access(o.holder).then(() => true, () => false)) ? o.holder : null;
  await (holder === null ? git(['update-ref', `refs/heads/${o.branch}`, o.was, o.made]) : o.checkout(holder, ['reset', '--keep', o.was]));
  return true;
};
