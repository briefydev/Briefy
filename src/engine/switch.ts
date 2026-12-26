// One session, every repo (M17 17.1 "spaces"): the attachment is the client's, so moving it is the client's own
// verb. `/repo <name>` picks a repo the daemon knows, `/repo add <path>` adopts a folder, Enter on the repos screen
// is the same move. The daemon moves the connection's event stream on `repo.attach`; this rebuilds the session
// from what it fetches, replays the new repo's tail, and keeps the cards other repos still have open. A repo this
// session already left is drawn from what it kept the moment you move (S17), and the fetch lands over it after.
import { existsSync } from 'node:fs';
import { basename, posix, resolve as resolvePath } from 'node:path';
import { homedir } from 'node:os';
import { pathId } from '../core/same-path.js';
import type { Client, There } from '../ui/client.js';
import { goneFrom } from '../core/repo.js';
import { plainly } from '../core/sentences.js';
import { daySaid, fetchAttachment, repos as listRepos, type Attachment } from './attach.js';
import type { Session } from './session.js';
import { fillHistory } from './card-line.js';
import { pickedSaid } from '../core/card-words.js';
import { tickedOn } from '../ui/card-model.js';
import { carriedFrom, openCards } from '../ui/card-queue.js';
import type { Question } from '../ui/state.js';
import { keptTimelines } from '../ui/screens/live-extra.js';
import { FAILED, type Tell } from '../ui/live.js';
import { statusAgain } from './status-again.js';
import { showUpdate } from './update-shown.js';

/** `/repo add <path>`: the word that adopts a folder rather than naming a known repo. */
const ADD = 'add ';
/** `~/x` is the developer's home and `./x` is relative to *this* terminal, as a shell would read them — the daemon's
 *  own cwd is another repo's, so a relative path must be absolute before it crosses the socket (R20 review). With
 *  the daemon on another machine both are read on that machine, from its home, as ssh and scp read them. */
const expandHome = (path: string, there: There | undefined): string => {
  const home = there?.home ?? homedir();
  const named = path === '~' || path.startsWith('~/') ? `${home}${path.slice(1)}` : path;
  return there === undefined ? resolvePath(named) : posix.resolve(home, named);
};

type Deps = { readonly client: Client; readonly session: Session; readonly say: Tell; /** Run once the move has landed: the effects a keystroke would run, and a repaint. */ readonly after: () => void; /** A folder was **adopted** rather than switched to: §C11 asks for a task tab with the composer focused, so the folder you just added is somewhere you can immediately type. An ordinary `/repo <name>` keeps the layout you had. */ readonly adopted: () => void };

type Known = { readonly name: string; readonly repo: string };
/** The path a target names: a known repo by its path, else by its one name; `add <path>` is the folder itself.
 *  `{ ambiguous }` when two repos share the name (paths are the identity; a name is a convenience). */
const resolve = (target: string, known: readonly Known[], there: There | undefined): string | { readonly ambiguous: readonly Known[] } | null => {
  if (target.startsWith(ADD)) return expandHome(target.slice(ADD.length).trim(), there);
  const byPath = known.find((r) => pathId(r.repo) === pathId(target));
  if (byPath !== undefined) return byPath.repo;
  const byName = known.filter((r) => r.name === target || basename(r.repo) === target);
  if (byName.length > 1) return { ambiguous: byName };
  return byName[0]?.repo ?? null;
};

/** What a target resolves to, or the sentence saying why it does not: two answers a caller has to tell apart
 *  before it can attach anything, and neither of them touches the session. */
const found = async (client: Client, target: string, here: string, there: There | undefined): Promise<{ readonly path: string } | { readonly said: string }> => {
  // **The repo this session is in is always known**, whatever `repos.list` answers: a folder git has never seen
  // is in no list, and it is the row the sidebar draws first — so a click on it answered `no such repo` for the
  // repo you were standing in (found reviewing §A2's own change).
  const listed = target.startsWith(ADD) ? [] : await listRepos(client);
  const known = here === '' || listed.some((r) => r.repo === here) ? listed : [...listed, { repo: here, name: basename(here) }];
  const path = resolve(target, known, there);
  if (path === null) return { said: `no such repo: ${target} · known: ${known.map((r) => r.name).join(' · ') || 'none'} · /repo add <path> adopts a folder` };
  if (typeof path !== 'string') return { said: `${String(path.ambiguous.length)} repos are named ${target}: ${path.ambiguous.map((r) => r.repo).join(' · ')} — say the path` };
  return { path };
};

/** What a switch that failed says. **Never an errno and never a `scandir` path** (R17, §P4): the owner clicked
 *  a row and read `cannot open /Users/me/Desktop/f2: ~/Desktop/f2 could not be read — ENOENT: no such file or
 *  directory, scandir '/Users/me/Desktop/f2'` — the same path three times, twice in the operating system's
 *  own words, and nothing at all about what to do next.
 *
 *  The folder being gone is the case worth its own sentence, because there is something to do about it. Every
 *  other reason keeps the daemon's own sentence, which already names the folder — it is only stripped of the
 *  machine's words and never prefixed with the absolute path a person just clicked on. A folder on the daemon's other
 *  machine (`briefy --host`) is not this disk's to ask about: the daemon's sentence is the whole answer there. */
export const cannotOpen = (path: string, error: string, home: string = homedir(), there?: There): string =>
  there !== undefined || existsSync(path) ? `${basename(path) || path} did not open${there === undefined ? '' : ` on ${there.target}`} — ${plainly(error, path)}` : goneFrom(path, home);

/** Adopted means new to this session. The folder it already stood in is attached with `add` too — once it is a
 *  repo (`repo-events.ts born`) — and that re-attach opened a second tab on nothing, every time (the owner's
 *  `f_1`, 2026-09-16): a folder you were in is not one you just added. */
const adopts = (target: string, was: string, a: { readonly repo: string; readonly folder?: string }): boolean => target.startsWith(ADD) && (a.folder ?? a.repo) !== was;

/** A folder this session stood in, named by its path: its room was kept when it was left (`attach.ts Place`), so a
 *  move to it need not wait on `repos.list` to know where it goes. A name still goes through `found`. */
const left = (s: Session, target: string): string | undefined => (target.startsWith(ADD) ? undefined : Object.keys(s.state().places).find((p) => pathId(p) === pathId(target)));

/** What a land on the folder already drawn keeps of what was read under it (task row 112): the crew's timelines, and
 *  the settings count — the tail counts every setting that moved again, from nothing, and under the same attachment
 *  that read as news: `settings.get` went out a second time for the move it had just answered (`settings-fetch.ts`). */
const readKept = (s: Session, before: ReturnType<Session['state']>): void => {
  const now = s.state();
  if (now.attached.folder === before.attached.folder) {
    const held = now.attached_seq === before.attached_seq ? before.watched : {
      ...before.watched,
      verification: Object.fromEntries(Object.entries(before.watched.verification ?? {}).map(([id, value]) => [
        id, { verdict: value.verdict, seqs: value.seqs, ...(value.merge === undefined ? {} : { merge: value.merge }), ...(value.error === undefined ? {} : { error: value.error }) },
      ])),
      checksPending: {},
    };
    // A key half typed stays where its own card came back with the read.
    s.set({ watched: keptTimelines(held, now.watched), ...(now.aside !== null && now.aside.id === before.aside?.id ? { editor: before.editor } : {}) });
  }
  if (now.attached_seq === before.attached_seq) s.set({ screen: { ...now.screen, settings: before.screen.settings } });
};

/** The cards an attach read puts back (`carried`: those this window heard and the read may be too old to hold) — and, where its `status` did not answer,
 *  that said and read again (`status-again.ts`). */
export const restored = (s: Session, a: Pick<Attachment, 'pending' | 'statusLost' | 'repo'>, carried: readonly Question[] = []): void => {
  s.dispatch({ type: 'local.restore', questions: [...a.pending, ...carried.filter((c) => !a.pending.some((q) => q.questionId === c.questionId))] });
  if (a.statusLost !== undefined) statusAgain(s, a.statusLost, a.repo);
};

/** **The daemon's answer, landed** (S17): the room rebuilt from it, its tail replayed, its cards and `carried`
 *  (still open as this window heard) restored. Then what was heard while the reads were out and is newer than the tail —
 *  the tail cannot hold it, and landing without it took back what the screen had already drawn. `asked`: the answer
 *  to a move `restore` already drew — the same attachment, so what it read is kept rather than read again. */
export const landed = (s: Session, a: Attachment, carried: readonly Question[], o: { readonly asked?: boolean } = {}): void => {
  const before = s.state();
  s.reattach(a, o);
  s.setExtra((x) => ({ ...x, waiting: a.waiting ?? [], ...daySaid(a) }));
  showUpdate({ setExtra: s.setExtra, focused: () => s.state().ui.focused }, a.update);
  for (const e of a.tail) s.event(e, { replayed: true });
  s.dispatch({ type: 'local.reopen', older: a.older === true });
  restored(s, a, carried);
  fillHistory(s, a.tail);
  readKept(s, before);
  const folder = a.folder ?? a.repo;
  for (const e of a.heard ?? []) if (e.repo === undefined || e.repo === folder) s.event(e);
};

/** A project you come back to, drawn as you left it, now (S17): the daemon's answer refreshes it after. The same
 *  move gives back the room a refused move had left. False, and nothing drawn, where `to` kept no room. */
const restoring = (d: Deps, to: string, from: string): boolean => {
  if (pathId(to) === pathId(from) || !d.session.restore(to)) return false;
  d.client.attach(to);
  d.after();
  return true;
};

/** How a move is made. `quiet`: a way home that is no news — the dry run's, back to the project it was started from (the
 *  sixth walk, 2026-11-29: after the tour and Esc, the project's chat kept `repo: linkbox6`). */
type Move = { readonly quiet?: boolean };

/** What a move says once it has landed, and the effects that follow it. */
const arrived = (d: Deps, at: { readonly target: string; readonly was: string; readonly move: Move | undefined }, a: Attachment): void => {
  const { target, was } = at;
  // **A folder joining the room is not an error** (§4b). It used to answer `not a git repo: <path> — a card is
  // up asking whether to make it one` and go no further; the folder is in the room now, chat works there, and
  // the daemon's own sentence says what that means. The git question waits for the first task line.
  if (at.move?.quiet !== true) d.say(a.note === undefined || a.note === '' ? `repo: ${basename(a.folder ?? a.repo)}` : a.note);
  if (adopts(target, was, a)) d.adopted();
  d.after();
};

export const createSwitch = (d: Deps) => async (target: string, move?: Move): Promise<void> => {
  const { client, session: s, say } = d;
  const { there } = s.props;
  if (target === '') return;
  if (target === ADD.trim()) {
    say('usage: /repo add <path> — the folder to adopt');
    return;
  }
  const was = s.state().attached.folder;
  const kept = left(s, target);
  const at = kept === undefined ? await found(client, target, was, there) : { path: kept };
  if ('said' in at) {
    say(at.said, '', FAILED);
    return;
  }
  const { path } = at;
  const restored = restoring(d, path, was);
  const seq = s.state().attached_seq;
  const a = await fetchAttachment(client, path, { adopt: target.startsWith(ADD) });
  // A move made since owns the screen: this answer is for a room no longer drawn.
  if (s.state().attached_seq !== seq) return;
  if (!a.ok) {
    if (restored) restoring(d, was, path);
    say(cannotOpen(path, a.error, homedir(), there), '', FAILED);
    return;
  }
  // A read that missed stands in empty: a room on screen is kept over it, and the next refresh recovers.
  if (!restored || a.value.missed !== true) landed(s, a.value, carriedFrom(s.state().screen), { asked: restored });
  arrived(d, { target, was, move }, a.value);
};

/** A card is answered in the repo that raised it (17.1): the asker there holds the promise, so the call names it. */
export const answerCardIn = (s: Session, call: (method: string, params?: unknown) => void) => (questionId: string, answer: string): void => {
  s.patch({ choice: 0, answering: null });
  const card = openCards(s.state().screen).find((q) => q.questionId === questionId), from = card?.repo;
  // Words typed at a card that takes several go with what is ticked on it.
  const picked = card?.several === true ? [...tickedOn(s.state().ui, card), answer] : undefined;
  call('question.answer', { questionId, answer: picked === undefined ? answer : pickedSaid(picked), ...(picked === undefined ? {} : { picked }), ...(from === undefined || from === '' ? {} : { repo: from }) });
};
