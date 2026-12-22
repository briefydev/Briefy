// Leaving a project (E7). Two words, because there are two things a person means:
//
//   `/repo archive <name>`  the row leaves the sidebar and **everything** is kept — every worktree, every byte,
//                           every task. Add the folder again and it comes back.
//   `/repo remove <name>`   the row leaves *and* briefy gives back what it was holding for that repo under its
//                           own home. One card first, naming the directory and the megabytes.
//
// **`forget` was the third name for the first of these and is gone** (§P4 called it that; plan.md §26 has the
// row). Two words for one act is two owners for one idea (R7): archiving is what forgetting did, down to the
// config fields it writes, so it is that verb under the name the rest of the product uses.
//
// Neither word touches the repo folder. `remove` removes exactly one directory — `~/.briefy/worktrees/<repo>` —
// and the card promises that in as many words, which is why the promise is proved by an `ls` of the folder
// before and after rather than by this comment.
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { sameKey } from '../core/same-path.js';
import { holdingsOf, releaseHoldings, unsavedIn, type Holdings } from './repo-holdings.js';
import { asideUnder } from '../workers/ignored-aside.js';
import { err } from '../core/result.js';
import type { Elsewhere, KnownRepo } from './repo-rows.js';
import type { Asker } from './ask.js';
import type { EventBus } from '../core/events.js';
import { megabytes, plural } from '../core/words.js';
import { hiddenAside, listedAgain, underHome, workingCopies } from '../core/repo.js';

/** What leaving needs of a front: the repos it may speak about, the card it raises, and the bus that says a row
 *  has gone. Named, so the two commands can be asked for without standing up a whole front. */
export type LeaveAsk = { readonly elsewhere: Elsewhere; readonly asker: Asker; readonly bus: EventBus; readonly home: string; /** Only ever passed by a test: which directory `~/.briefy/worktrees` is. */ readonly worktrees?: string };

/** The two words, and the one place they are spelled. */
export const ARCHIVE = 'archive';
export const REMOVE = 'remove';

/** The answers the card offers. `remove` is the word the accept line names, so it is the word on the row you
 *  press — a card whose yes is spelled `y` teaches nothing about what it is about to do. */
const TAKE_IT = REMOVE;
const LEAVE_IT = 'keep it';

/** Which repo a target names, or the sentence saying why it names none. The **path** wins over the name, and two
 *  repos of one name are two paths — the same reading `/repo <name>` and `/repo forget` already had (§P4). */
const pick = (target: string, all: readonly KnownRepo[]): KnownRepo | { readonly said: string } => {
  // Only an absolute target is a path: `sameKey('f2', …)` would resolve the name against the daemon's own cwd.
  const byPath = isAbsolute(target) ? all.filter((r) => sameKey(r.repo, target)) : [];
  // A set-aside wears its project's name too; the name means the project that is there, and `/repo` prints the
  // set-aside's own key beside its line for the one time you mean the earlier one.
  const living = all.filter((r) => r.name === target && r.aside === null);
  const named = byPath.length > 0 ? byPath : living.length > 0 ? living : all.filter((r) => r.name === target);
  const one = named[0];
  if (one === undefined) return { said: `no repo named ${target} · known: ${all.map((r) => r.name).join(' · ') || 'none'}` };
  return named.length > 1 ? { said: `${String(named.length)} repos are named ${target}: ${named.map((r) => r.repo).join(' · ')} — say the path` } : one;
};

/** A project with a worker still in it is not a project you may take out from under it (E7's accept line). It is
 *  refused rather than queued: the one thing worse than a row you cannot remove is a row that vanished while a
 *  worker was writing into the checkout underneath it. */
const busyHere = (r: KnownRepo): string => `${r.name} has ${plural(r.live, 'task')} still running — briefy will not take a project out from under a worker. stop or pause them first, then ${r.gone ? `/repo ${ARCHIVE}` : `/repo ${REMOVE}`} ${r.name}`;

/** What briefy holds for the repo, and the rows among it whose work no branch holds (`unsavedIn`). */
type Goes = Holdings & { readonly unsaved: readonly string[] };

/** The card, in the order a person reads it: what this is, what goes, what is kept, and the promise. The block a
 *  card draws is the whole of `text`, wrapped and scrollable, so each fact gets its own line rather than being
 *  buried in a sentence with the others (§4a S5). **Work no branch holds is said by name**: the branches keep what
 *  was committed, and a stopped task's edits are only in its checkout (tasks 2026-09-25 row 7). */
const cardText = (r: KnownRepo, h: Goes, home: string): string =>
  [
    `remove ${r.name} from briefy?`,
    ``,
    // Nothing held is nothing to list: a card that says "0 worktrees · 0.0 MB" and warns about a prune of
    // checkouts that do not exist is a card about git, not about the project (Part G, 2026-09-15).
    ...(h.worktrees === 0 ? ['briefy is holding nothing for this project.'] : [`goes: ${workingCopies(h.worktrees)} · ${megabytes(h.bytes)} under ${underHome(h.dir, home)}`]),
    ...(h.unsaved.length === 0 ? [] : [`goes too: work in ${h.unsaved.join(' · ')} that no branch holds`]),
    kept(r, home),
    ...(!bare(r) ? [`kept: ${plural(r.tasks, 'task')} in history, and every briefy/ branch the work is on`] : r.tasks === 0 ? [] : [`kept: ${plural(r.tasks, 'task')} in history`]),
    // Leaving starts the folder's chat again (task row 104); the card says so, or the empty room is the surprise.
    `kept: its chat, put away — it starts fresh there`,
    ...(h.worktrees === 0 ? [] : [``, `git still lists those checkouts in your repo until a git worktree prune; nothing else changes.`]),
  ].join('\n');

/** A folder git has never seen (§4b) — the owner's `cv`: no `.git` to promise untouched and no branch for any work
 *  to be on, so its card says neither (2026-10-08). */
const bare = (r: KnownRepo): boolean => !r.gone && !existsSync(join(r.repo, '.git'));

/** The folder's own line. A folder that is still there is the whole promise of the item; a folder that is
 *  already gone cannot be promised anything, and saying it would be untouched would be a card telling you about
 *  a place that is not there (§P4's own lesson). */
const kept = (r: KnownRepo, home: string): string =>
  r.gone ? `gone already: your folder at ${underHome(r.repo, home)} is not on disk — briefy is only giving back its own` : `kept: your folder at ${underHome(r.repo, home)} — not one file of it is touched${bare(r) ? '' : ', .git included'}`;

/** What each answer costs, keyed by the answer — the row you are on says it under itself. */
// Nothing held gives nothing back, and leaves no checkout for `^Z` to miss: "0.0 MB given back" on a folder with
// no git was the card about git that Part G took out of the lines above it (2026-10-08).
const cost = (h: Goes): Readonly<Record<string, string>> => ({ [TAKE_IT]: h.worktrees === 0 ? '^Z brings the row and its chat back' : `${megabytes(h.bytes)} given back${h.unsaved.length === 0 ? '' : ` · ${h.unsaved.join(' · ')} lose what no branch holds`} · ^Z brings the row and its chat back, not the checkouts`, [LEAVE_IT]: 'nothing changes' });

/** The line the transcript and the phone keep, which is the full record of what was done. */
const removedLine = (r: KnownRepo, h: Holdings, home: string): string =>
  `${r.name} is out of briefy — ${h.worktrees === 0 ? '' : `${workingCopies(h.worktrees)} (${megabytes(h.bytes)}) cleaned up under ${underHome(h.dir, home)}; `}your folder at ${underHome(r.repo, home)} is untouched${bare(r) && r.tasks === 0 ? '' : `, ${plural(r.tasks, 'task')} stay in history`} and its chat is put away; ^Z puts the row and the chat back`;

const archivedLine = (r: KnownRepo, home: string): string =>
  `${r.name} is out of the sidebar — everything about it is kept: ${plural(r.tasks, 'task')} in history, its chat put away, nothing touched on disk. ^Z puts it back with its chat; /repo add ${underHome(r.repo, home)} puts the row back later`;

const usage = (word: string): string => `usage: /repo ${word} <name> — the project to ${word === REMOVE ? 'take out of briefy, leaving your folder alone' : 'put away, keeping everything'}`;

/** A set-aside (`renew.ts`) is a line of `/repo`, not a row, and briefy holds nothing under its key: hiding the
 *  line is the whole of what either word can do to one, and both do exactly that — with no card, and in words
 *  that name neither the sidebar it was never in nor a `/repo add` of a key that is no folder (R20 review, M7).
 *  The event carries the label, so every client's corner says the same sentence this answer does (R7). */
const hideAside = async (o: LeaveAsk, found: KnownRepo, aside: NonNullable<KnownRepo['aside']>): Promise<string> => {
  await o.elsewhere.archive(found.repo);
  o.bus.emit({ type: 'repo.left', path: found.repo, name: found.name, removed: false, worktrees: 0, bytes: 0, tasks: found.tasks, label: aside.label });
  return hiddenAside(aside.label);
};

/** What both words do before either does its own thing: refuse an empty target, a name that names no repo, and a
 *  repo with a worker still in it — and hide a set-aside outright, since hiding is all either can do to one. One
 *  owner, because the two would otherwise drift apart on which repos may be left (R7). A set-aside's rows may
 *  still read `running` — their workers went with the attachment that held them, and no worker can be in a repo
 *  that is no longer at its path — so a set-aside is never busy. */
const leaving = async (o: LeaveAsk, word: string, target: string): Promise<KnownRepo | { readonly said: string }> => {
  if (target === '') return { said: usage(word) };
  const found = repoFor(o, target);
  if ('said' in found) return found;
  if (found.aside !== null) return { said: await hideAside(o, found, found.aside) };
  return found.live > 0 ? { said: busyHere(found) } : found;
};

/** What both words end on: the row out of the sidebar, and the event every client hears — with where the folder's chat
 *  began, since leaving starts it again and `^Z` gives it back (task row 104). */
const left = async (o: LeaveAsk, found: KnownRepo, gave: { readonly removed: boolean; readonly worktrees: number; readonly bytes: number }): Promise<void> => {
  const chat = o.elsewhere.chatFrom(found.repo);
  await o.elsewhere.archive(found.repo);
  o.bus.emit({ type: 'repo.left', path: found.repo, name: found.name, ...gave, tasks: found.tasks, chat });
};

/** `/repo archive <name>`: the row leaves, nothing else moves. No card, because nothing is lost — the folder is
 *  where it was, the tasks are where they were, and adding the path again undoes it. */
export const archiveRepo = async (o: LeaveAsk, target: string): Promise<string> => {
  const found = await leaving(o, ARCHIVE, target);
  if ('said' in found) return found.said;
  await left(o, found, { removed: false, worktrees: 0, bytes: 0 });
  return archivedLine(found, o.home);
};

/** `/repo remove <name>`: one card, then the row and briefy's own checkouts for that repo. */
export const removeRepo = async (o: LeaveAsk, target: string): Promise<string> => {
  const found = await leaving(o, REMOVE, target);
  if ('said' in found) return found.said;
  const measured = await holdingsOf(found.repo, o.worktrees);
  const holdings = { ...measured, unsaved: await unsavedIn(measured.dir, o.elsewhere.held()) };
  const answer = await o.asker.ask(cardText(found, holdings, o.home), [TAKE_IT, LEAVE_IT], { kind: 'question', consequences: cost(holdings) });
  if (answer !== TAKE_IT) return `${found.name} is still here — nothing was touched`;
  // What git ignores that a task made goes aside first, and is said after (`ignored-aside.ts asideUnder`).
  const kept: string[] = [];
  const aside = await asideUnder(holdings.dir, (k) => { kept.push(k); });
  const given = aside.ok ? await releaseHoldings(holdings) : err(aside.error.message);
  const also = kept.map((k) => ` · ${k}`).join('');
  if (!given.ok) return `${found.name} is still here — ${underHome(holdings.dir, o.home)} could not be removed: ${given.error}${also}`;
  await left(o, found, { removed: true, worktrees: holdings.worktrees, bytes: holdings.bytes });
  return `${removedLine(found, holdings, o.home)}${also}`;
};

/** The repo a target names, read off the one list both words share — every repo this daemon knows, whether or
 *  not its folder is still on disk. */
const repoFor = (o: LeaveAsk, target: string): KnownRepo | { readonly said: string } => {
  const all = o.elsewhere.known();
  return all.ok ? pick(target, all.value) : { said: all.error };
};

/** `^Z`: the row comes back. The checkouts do not — `remove` gave them back and there is nothing to put where
 *  they were, so the sentence says which half this undoes rather than letting the word "undone" imply both
 *  (`core/undo.ts`: refuse rather than guess, and say what an inverse actually does). A set-aside comes back as
 *  the `/repo` line it was, and is asked of the list, since the path alone cannot say which it is (M7). */
export const restoreLine = (o: Pick<LeaveAsk, 'elsewhere'>, repo: string): string => {
  const all = o.elsewhere.known();
  const aside = all.ok ? all.value.find((r) => sameKey(r.repo, repo))?.aside ?? null : null;
  return aside === null ? `${basename(repo) || repo} is back in the sidebar` : listedAgain(aside.label);
};
