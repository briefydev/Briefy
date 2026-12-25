// The offer to make a folder a repo — one producer, every way in.
//
// It replaces the question `init-here.ts` asked on the plain tty before the room opened. That question could
// only be asked at launch, on a terminal, once: a folder added from the rail got an error telling you to restart
// the program, a phone was never asked at all, and answering "no" turned tasks off until you quit (§27.1 1.33).
// A card has none of those limits — it crosses to every client (`serve.ts` CROSSES_REPOS), it survives a
// reattach (`status.pending`), and it can be raised again.
//
// It asks about the **outcome**, not the mechanism. A developer and someone who has never typed `git init` read
// the same card: the rows say what happens, and the line under the row you are on says it in git's words.
// Work asked for where no project lives makes a project instead, with no card (`made-project.ts`).
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { repoKey } from '../core/same-path.js';
import { cancellationSignal, withoutCancellation } from '../core/abort.js';
import { initCardId } from '../core/init-card.js';
import { INIT } from '../core/budgets.js';
import { plural } from '../core/words.js';
import { refusedInit, refusedPlace, startsProject } from '../core/refuse-init.js';
import { pastedPath, recoveryLine, recoveryOf, type Recovery } from '../core/recovery.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { FIRST_COMMIT_NEXT, goneFrom, underHome, type FolderState } from '../core/repo.js';
import { plainly } from '../core/sentences.js';
import type { EventBus } from '../core/events.js';
import { UNASKED, type Asker } from './ask.js';
import { hashOf } from '../core/prefix.js';
import { countFiles, inspect, type Inspection } from './inspect.js';
import { log } from '../core/log.js';
import { initRepo } from './init-repo.js';
import { diskKind, type DiskKind } from './local-disk.js';
import { callOf, createMade, settledNow, unaskedBy } from './made-project.js';

const SET_UP = 'set it up';
const NOT_NOW = 'not now';
const STAYS_OFF = 'chat works; tasks stay off';
/** The empty folder's two answers: a `y`/`n` card reads `Yes` / `No` (`ui/card-model.ts`), as every confirmation does. */
const YES = 'y';
const NO = 'n';

/** Declining is a full answer, not a failure — chat goes on, and this names the way back. It leads with the answer:
 *  the chat read the old line, which began with what stays off, as an init that "did not seem to take", and went to
 *  check whether the folder was a repo after the owner had said not now (2026-12-04). */
export const OFF = 'declined on the card: git is not set up and nothing changed — chat works; tasks stay off in this folder until it is a repo, and /init offers again, any time';

const NAMED_SKIPS = 3;
const unreadIn = (what: Inspection): number => what.unread?.length ?? 0;
/** The ⚠ card's cases, which stand on every dial: a secret, or a file too large to read for one, would be committed. */
const warns = (what: Inspection): boolean => what.risky.length > 0 || unreadIn(what) > 0;
/** How much of the card's one line a folder's name may take before it is trimmed to its last two segments. */
const PATH_CHARS = 40;

/** `node_modules 12904, .env, server.pem` — biggest first, and the secrets named whatever their size, because
 *  being told the dangerous one was kept out is the whole reassurance. A count only where git gave one. */
const skipLine = (what: Inspection): string => {
  const named = new Set(what.protected);
  const big = what.skips.filter((s) => !named.has(s.name)).slice(0, NAMED_SKIPS).map((s) => (s.count > 1 ? `${s.name} ${String(s.count)}` : s.name));
  const all = [...big, ...what.protected];
  return all.length === 0 ? '' : ` · skips ${all.join(', ')}`;
};

/** What the row you are on costs, in git's words. The `.gitignore` is named apart from the count because it is
 *  briefy's file, not one of theirs — the commit holds one more thing than the number says, and hiding that in
 *  the total would make the card quietly wrong. */
const consequencesFor = (what: Inspection, state: FolderState): Readonly<Record<string, string>> => ({
  [SET_UP]: `${state === 'unborn' ? 'a first commit' : 'git init + a first commit'} of what is here (${plural(what.takes, 'file')}${what.ignore === '' ? '' : ' + a .gitignore'})${skipLine(what)}`,
  [NOT_NOW]: STAYS_OFF,
});

/** Nothing here to lose: `takes === 0 && skips.length === 0`, **not** `takes === 0`. `takes` is counted with the
 *  proposed ignore file in force, so a folder holding only a `.env`, a key and a `node_modules` also takes nothing
 *  — and read as empty, that folder was once committed whole with no card (bugs.md row 4, R20 review 2026-09-06). */
const isEmpty = (what: Inspection): boolean => what.takes === 0 && what.skips.length === 0;

/** The card, in one shape for both folders. **An empty folder is asked too** (row 12, the owner 2026-09-16: "it
 *  never asked for the git prompt though it's a new folder" — "ask"). Since 09-06 it was born free because "0
 *  files" read as a card with no question in it; the owner reads the same silence as a repo made behind their
 *  back. Its words are its own — there is no safety net to speak of, only the fact and the one thing a yes does —
 *  and its answers are the plain `y`/`n` every confirmation card uses. No writes nothing, and says the line is kept:
 *  the client parks the line while this card is up and puts it back in the composer on a no (`engine/file-task.ts`). */
type Card = { readonly text: string; readonly options: readonly string[]; readonly consequences: Readonly<Record<string, string>> };
const cardFor = (where: string, what: Inspection, state: FolderState, why: Why | undefined): Card =>
  isEmpty(what)
    ? { text: `${where} is an empty folder with no git project. Make it one?`, options: [YES, NO], consequences: why === 'git' ? { [YES]: 'a first commit of 0 files', [NO]: 'nothing is written' } : { [YES]: 'a first commit of 0 files; your line goes out after', [NO]: 'nothing runs here; the line you typed is kept' } }
    : { text: question(where, what, state, why), options: [SET_UP, NOT_NOW], consequences: consequencesFor(what, state) };

/** `~/site`, not `/Users/you/site`, and `…/scratch/site` rather than eleven segments of one.
 *
 *  The card's body is one line and it clips: driving it (R27) on a deep path ate the question itself, leaving
 *  the reader a path and an ellipsis. Home is the half of a path a person already knows, and past that the last
 *  two segments are the half that identifies the folder — the rest is where it happens to live. */
const HEAD = 2;
const shorten = (folder: string, home: string): string => {
  const named = underHome(folder, home);
  if (named.length <= PATH_CHARS) return named;
  const parts = named.split('/').filter((p) => p !== '');
  return `…/${parts.slice(-HEAD).join('/')}`;
};

/** One line, because the card's body *is* one line — it clips with an ellipsis, and driving it (R27) showed the
 *  sentence that explains the whole thing to someone who has never typed `git init` was the half being cut. The
 *  rows and their consequence lines carry the rest, which is where the detail belongs anyway. */
const question = (where: string, what: Inspection, state: FolderState, why: Why | undefined): string => {
  // No `press e`: `e` is a permission card's key (`ui/card-keys.ts` gates it on `q.input`), and this card has
  // none — naming a key that does nothing is the `git init here?` defect over again (R20 review). The answer
  // to a secret that would still be committed is to say so plainly and let them decline.
  if (what.risky.length > 0) return `⚠ ${plural(what.risky.length, 'secret')} in ${where} would be committed — ${what.risky.join(', ')}. add ${what.risky.length === 1 ? 'it' : 'them'} to a .gitignore first, or set up the safety net as it is?`;
  if (unreadIn(what) > 0) return `⚠ ${plural(unreadIn(what), 'file')} in ${where} ${unreadIn(what) === 1 ? 'is' : 'are'} too large to read for secrets in time and would be committed unread, the largest: ${(what.unread ?? []).slice(0, NAMED_SKIPS).join(', ')}. set up the safety net as it is?`;
  // The question names the reason it was raised: work about to go to workers, or git asked for itself (`/init`, the
  // chat's own `git init` for "commit this"), where no worker is coming and "workers are about to" was untrue.
  if (why === 'git') return state === 'unborn' ? `${where} has no commits yet — make the first commit of what is here?` : `set up git in ${where}, so its work is saved and can be undone?`;
  return state === 'unborn'
    ? `${where} has no commits yet, and a task branches from the last one — make the first commit?`
    : `workers are about to change files in ${where} — set up a safety net first, so anything they do can be undone?`;
};

/** What raising the offer did, known as soon as it is decidable — **before** anybody answers the card.
 *
 *  A caller that has to say something to a person right now (the attach handler) cannot wait for the answer,
 *  and must not guess: `serve.ts` used to announce "a card is up" the moment it fired the offer, so a folder
 *  that was refused — unreadable, on the refusal list, holding repos — was reported as having a card nobody
 *  could find. The owner hit exactly that on two rows of their own rail (2026-09-06). */
export type Raised = {
  /** True when a card really went up and is waiting for an answer. */
  readonly asked: boolean;
  /** What became of it. Already settled when `asked` is false. */
  readonly settled: Promise<Result<string, string>>;
};

/** The offer is the machine's and has no dial of its own: the attachment that raises it hands its reading in as
 *  `Asked.nobody` (`boot.ts`). */
export type Offer = (folder: string, o?: Asked) => Promise<Result<Raised, string>>;
/** The front's call the card holds up, when a call filed the line (task row 100): its row says it waits on you, never
 *  that it runs, while the card is up (`ui/screens/call-rows.ts`). `words`: what the work was asked in, the owner's line
 *  first (`delegated.ts`) — where no project lives, they ask for a new one. `progress` hears how far a long copy is. `from`: who
 *  sent the line when no terminal did (`front-actions.ts lineFrom`) — nothing moves into a project made for it. `more`:
 *  what the person typed at a card since, which goes on with the line (`project-files.ts withMore`). */
/** Why the offer is raised, which is what its card asks: `work` (the default), a line about to go to workers; `git`, git
 *  asked for itself — `/init` typed, or run by the chat for "commit this" — with no worker coming. */
type Why = 'work' | 'git';
export type Asked = { /** Nobody is asked here, as `never.ts nobodyAskedFor` reads the folder's dial; absent where somebody is, as a caller with no dial (`/init` on a machine-wide asker, the evals) leaves it. */ readonly nobody?: boolean; /** Why it is raised (`Why`); absent is `work`. */ readonly why?: Why; /** A project of its own for the line, even where one lives (the delegate's `project: "new"`). */ readonly anew?: true; /** The new project's name, as the chat gave it (`project: "new: <name>"`); absent or empty, it is named by the day. */ readonly name?: string; readonly callId?: string; /** The turn of a line typed here, for a card no call raised. */ readonly turnId?: string; readonly here?: true; /** The line is the user's own work, from this machine (`OriginFacts.ranAsPerson`). */ readonly own?: true; /** The folder whose chat asks (`ask.ts Placed`). */ readonly raisedIn?: string; readonly words?: readonly string[]; readonly progress?: (text: string) => void; readonly from?: string; /** The user typed the line at this machine (`front.ts`). */ readonly atMachine?: true; readonly more?: string; /** The key of the line you sent (`delegated.ts Said.line`): one project per line, found by it (`OfferDeps.lineMade`). */ readonly line?: string; /** **Where the line goes, told to the filing that asked** (the owner, 2026-11-30): a project made for it, or one made before that it was taken to. The filing files the line there itself, in the same call (`delegated.ts`); `takeBack` is for a call stopped before it filed. */ readonly made?: (at: MadeAt) => void };
/** A project the line goes to: the folder, where it is in Finder's words, and how what was made for it is taken back. */
export type MadeAt = { readonly folder: string; readonly place: string; readonly takeBack: () => Promise<string> };
/** How a folder is born: its state, who was not asked and why (`unaskedBy`), and — for a folder Briefy made for a line —
 *  where it is and that line as it goes there (`repo.initialised.made`), the files dropped in for it, each in its first
 *  commit whatever the ignore file says (`init-repo.ts`), and the folder the line was typed in (`from`), whose settings it
 *  may keep (`OfferDeps.carry`). */
export type Birth = { readonly state: FolderState; /** `line`: Briefy's own setup for your line, on every dial (the owner, 2026-11-30). */ readonly unasked: 'dial' | 'moved' | 'line' | null; readonly made?: { readonly place: string; readonly line: string; readonly asked: string; readonly key?: string; readonly copies?: { readonly at: string; readonly source: string; readonly bytes: number }[]; readonly ignore?: string }; readonly drops?: readonly string[]; readonly from?: string; /** `Asked.own` and `Asked.atMachine`, for what is kept of `from`. */ readonly own?: true | undefined; readonly atMachine?: true | undefined; /** The line Briefy set the folder up for with no card: on the birth, for `^Z`. */ readonly key?: string };

/** The daemon's one offer, and which folders it is making a repo of right now. `git init` and the first commit
 *  are two git calls with a gap between them, and a daemon that reads `.git` in that gap (`serve.ts`, T32) must
 *  not take its own half-made repo for one made by hand — it did, and one birth went out on the wire twice. */
export type SharedOffer = Offer & { readonly making: (folder: string) => boolean };

/** What the **pick** does before a folder is attached (§4b). It never asks and it almost never fails:
 *
 *   · a place no project lives — home, a machine root, a whole disk, one of home's own folders, a synced
 *     folder — is refused here and the folder is not added at all. No yes makes any of those right (R11).
 *   · anything else — an empty folder included, since row 12 — joins the room as it is. The git question
 *     belongs to the first task line and is asked there, by `delegated()`, because that is the only moment
 *     where the answer changes anything.
 *
 *  The sentence it answers with on success is what the toast says; `err` is the refusal. */
export type Prepare = (folder: string) => Promise<Result<string, string>>;

/** How long to wait before asking git a second time. A probe that failed once on a folder that has just been
 *  made — the dialog's own New Folder button, a `mkdir` a moment ago — is the case a retry exists for: the
 *  first refusal the owner hit went through on the second try (§4b). */
const RETRY_MS = 300;

/** The probe, with one retry. A failure the second time is a failure worth a sentence. */
const probed = async (folder: string): Promise<Inspection> => {
  const first = await inspect(folder);
  if (first.probed) return first;
  await new Promise<void>((done) => {
    setTimeout(done, RETRY_MS).unref();
  });
  const again = await inspect(folder);
  if (!again.probed) log(`probe failed for ${folder}: ${again.failure?.kind ?? 'unknown'} — ${again.failure?.detail ?? ''}`);
  return again;
};

/** What each probe failure says of the folder, named as the person reads it (`where`). One sentence per kind, each naming
 *  what to do rather than only what went wrong (R17): the old one said the same thing to all four, and none of them could
 *  be acted on. */
const saidOf = (where: string, failure: Inspection['failure']): string => {
  if (failure?.kind === 'missing') return `${where} does not exist (any more) — pick it again`;
  if (failure?.kind === 'denied') return `macOS is not letting briefy read ${where} — System Settings → Privacy & Security → Files and Folders, allow the terminal (or node), then try again`;
  if (failure?.kind === 'timeout') return `${where} is large: the probe took longer than ${String(Math.round(INIT.probeMs / MS_PER_SECOND))} s to say what a first commit would take`;
  return failure === undefined ? `briefy could not read ${where} well enough to say what a first commit would take — nothing has been changed` : `git could not read ${where}: ${failure.detail}`;
};

const MS_PER_SECOND = 1000;

/** Raise it and wait for the answer as well — for a caller that asked on a person's behalf and is looking at
 *  the outcome (`/init`). The attach handler deliberately does not: it has a reply to send now, and only needs
 *  to know whether a card went up. */
export const settled = async (offer: Offer, folder: string, by: Asked = {}): Promise<Result<string, string>> => {
  const raised = await offer(folder, by);
  return raised.ok ? raised.value.settled : raised;
};

/** `stateOf` answers on git's word or not at all: a git that could not run is neither a fresh folder nor a repo,
 *  and the sentence it hands back is what the pick or the offer says instead of asking anything (R20 review, row 4).
 *  `carry`: the settings a project made for a line starts on, those of `from` where it was typed at this machine (`choices.ts carriedFrom`).
 *  Absent — a test, an eval — and it is not done. */
export type OfferDeps = { readonly asker: Asker; readonly bus: EventBus; readonly home: string; readonly stateOf: (folder: string) => Promise<Result<FolderState, string>>; readonly carry?: (from: string, to: string, by: { readonly own: boolean; readonly atMachine: boolean }) => Promise<void>; /** The project already made for a line, by its key (`made-project.ts lineMade`), or null. */ readonly lineMade?: (line: string) => Promise<string | null>; /** Whether a line undo took this folder's safety net back (cards2-10). */ readonly undoneIn?: (folder: string) => boolean; /** The folder's disk (`local-disk.ts diskKind`): a test's own. */ readonly disk?: ((folder: string, home: string) => Promise<DiskKind>) | undefined };

/** Raise the offer for a folder, or say why it will never be offered. `ok` means the folder is a repo now and
 *  the caller may go on; `err` carries the sentence a person reads. */
export const createPrepare = (d: OfferDeps): Prepare => async (folder) => {
  const at = repoKey(folder);
  // **A folder that is not there is not a folder that failed** (§P4). It is the one refusal with something to
  // do about it. Said here, so the relay and the phone hear it too, and before git is asked, whose own word for a
  // folder it cannot enter is a failure to answer, not "gone".
  if (!existsSync(at)) return err(goneFrom(at, d.home));
  // **A repo is a repo wherever it is.** The refusal list is about folders briefy might be asked to *make* into
  // one — nobody's home directory, nobody's whole disk, nothing inside a folder that syncs — and a project
  // somebody already keeps in `~/Dropbox` is none of those.
  const asked = await d.stateOf(at);
  if (!asked.ok) return asked;
  const state = asked.value;
  if (state === 'repo') return ok('');
  const refused = refusedPlace(at, d.home);
  if (refused !== null) return err(refused);
  const entries = await tryCatch(() => readdir(at));
  // A folder briefy cannot even list is not one it can attach: say so here rather than in the room, and in
  // words rather than in the operating system's (R17).
  if (!entries.ok) return err(`${shorten(at, d.home)} could not be read — ${plainly(entries.error.message)}`);
  // **An empty folder joins as it is** (row 12). It was born a repo here — `git init` and an empty first commit,
  // no card — so a folder made with the dialog's own New Folder button was a repo in one step; the owner read
  // that as never having been asked. The git question belongs to the first task line, whatever the folder holds.
  // **A `git init` with nothing committed has git**: only the first commit is missing.
  if (state === 'unborn') return ok(`${shorten(at, d.home)} · git repo, no commits yet — chat works here; ${FIRST_COMMIT_NEXT}`);
  return ok(`${shorten(at, d.home)} · no git yet — chat works here; the first task sets up its safety net (git)`);
};

/** A card or a project being made, and the filings of its line waiting to be told where it is (`Asked.made`). */
type Open = { readonly told: Set<NonNullable<Asked['made']>>; at: MadeAt | null; raising: Promise<Result<Raised, string>> };

/** The ⚠ card goes with the call's stop; any other git card the dial reaching full-auto takes down. */
const heldBy = ({ risky }: { readonly risky: boolean }): { readonly dialTakes?: true; readonly signal?: AbortSignal } => {
  if (!risky) return { dialTakes: true };
  const stop = cancellationSignal();
  return stop === undefined ? {} : { signal: stop };
};

/** The line a birth is for, where the filing carries one — only where Briefy runs `git init` itself (`fresh`): a folder the
 *  person ran it in (`unborn`) keeps its `.git` when the line is taken back, so no line owns it (`made-back.ts bornBack`). */
const keyOn = (by: Asked, state: FolderState): { readonly key?: string } => (by.line === undefined || state !== 'fresh' ? {} : { key: by.line });
/** What a birth made of the folder: a repo, or the first commit of one the person had. */
const bornOf = (state: FolderState, where: string): string => (state === 'unborn' ? `Briefy made the first commit in ${where}` : `${where} is a repo now`);
/** Past this, a folder's first commit asks once (the owner, 2026-11-30). */
const OWN_SETUP_BYTES = 2_147_483_648;

export const createOffer = (d: OfferDeps): SharedOffer => {
  // One card per folder however many clients ask, the settled-promise pattern `born.ts` uses. A refusal is not
  // cached: the folder can change, and "not now" has to be askable again by `/init` in the same session. **A project is
  // one line's** (`keyOf`): the filings of one line join it — each told where it is made (`made`) — and another line's
  // makes its own, side by side.
  const open = new Map<string, Open>();
  /** The folders between their `git init` and their first commit, by the key the attachment is held under. */
  const making = new Set<string>();

  /** Make it, and tell everything that decided otherwise. The fact has to reach everything that read
   *  `repo === ''` when this session attached, or the folder is a repo and the session still says tasks are
   *  off — the dead end, one step later (R29). A folder Briefy made for a line says so on the event (`made`), with the
   *  settings of the folder the line was typed in kept for it first, so the terminal that follows finds them there. */
  const born = async (folder: string, what: Inspection, b: Birth): Promise<Result<string, string>> => {
    making.add(folder);
    try {
      // An empty folder gets `.git` and nothing else — no ignore file over nothing — as `born.ts` has always made one.
      const made = await initRepo(folder, isEmpty(what) ? { ...what, ignore: '' } : what, b.state, { drops: b.drops });
      // Nobody was asked (full-auto): nobody is asked now either — the one line, with the way out.
      // A failed first commit is one line with the fix (the owner, 2026-11-30): no card to try again on.
      if (!made.ok) return err(failedLine(folder, made.error, b));
      if (b.from !== undefined) await d.carry?.(b.from, folder, { own: b.own === true, atMachine: b.atMachine === true });
      // On the folder's own stream (the owner, 2026-11-30): what `^Z` there reads. It still reaches every client (`serve.ts`).
      d.bus.forRepo(folder).emit({ type: 'repo.initialised', folder, files: made.value.files, ignored: made.value.ignored, how: 'card', ...(b.made === undefined ? { kept: true as const } : { made: b.made }), ...(b.key === undefined ? {} : { setup: { line: b.key, ignore: isEmpty(what) ? '' : what.ignore } }) });
      const why = b.unasked === null ? '' : ` · set up without asking: ${unaskedBy(b.unasked)}`;
      return ok(`${bornOf(b.state, shorten(folder, d.home))} — ${plural(made.value.files, 'file')} in the first commit${made.value.ignored ? ', and a .gitignore' : ''}. tasks can run here${why}`);
    } finally {
      making.delete(folder);
    }
  };

  /** What a birth failed of, and the way out, with where the folder is as the person reads it: a project Briefy made in
   *  Finder's words (`made.place`), never by a home path — and, since it is taken back, never "nothing has been changed". */
  const recovered = (folder: string, message: string, b: Birth): Recovery & { readonly where: string } => {
    const where = b.made?.place ?? shorten(folder, d.home);
    return { ...recoveryOf(message, where, b.made === undefined ? {} : { after: '', command: pastedPath(folder, d.home) }), where };
  };

  /** The birth failed, in the words a person acts on: the reason and the way out, never the operating system's
   *  own — `git init failed: Command failed: git init -q /Users/…` was the whole pane's answer, cut off at the
   *  path (the owner, 2026-09-21). */
  const failedLine = (folder: string, message: string, b: Birth): string => {
    const r = recovered(folder, message, b);
    return recoveryLine(r, `${r.where} could not be set up as a repo`);
  };

  /** What an answer makes of the folder. `UNASKED` is the dial reaching full-auto under the card (row 11's
   *  `unask`): the offer answers as full-auto would have. Anything that is not a yes is a no (R20 review, `ask.ts`). */
  const answered = (folder: string, what: Inspection, state: FolderState, answer: string): Promise<Result<string, string>> => {
    if (answer === SET_UP || answer === YES) return born(folder, what, { state, unasked: null });
    return answer === UNASKED ? born(folder, what, { state, unasked: 'moved' }) : Promise.resolve(err(OFF));
  };

  /** **Briefy's own setup, with no card** (the owner, 2026-11-30): a folder git has never seen, for a filing that carries a
   *  line (cards2-9), on a disk inside this machine (`local-disk.ts`), up to 2 GB. A repo the person made themselves keeps
   *  its card (cards2-11), and so does a folder whose safety net a line undo took back (cards2-10). */
  const ownSetup = async (folder: string, state: FolderState, what: Inspection, by: Asked): Promise<DiskKind> => {
    if (by.words === undefined || state !== 'fresh' || (what.bytes ?? 0) > OWN_SETUP_BYTES || d.undoneIn?.(folder) === true) return 'ask';
    return (d.disk ?? diskKind)(folder, d.home);
  };

  /** A folder set up with no card — nobody is asked, or it is Briefy's own setup — or refused in words; null: the card. */
  const unaskedFor = async (folder: string, o: { readonly state: FolderState; readonly what: Inspection; readonly nobody: boolean; readonly by: Asked }): Promise<Result<Raised, string> | null> => {
    if (o.nobody) return settledNow(await born(folder, o.what, { state: o.state, unasked: 'dial', ...keyOn(o.by, o.state) }));
    const own = await ownSetup(folder, o.state, o.what, o.by);
    if (own === 'network') return err(`${shorten(folder, d.home)} is on a network share: Briefy sets up no safety net there, as two machines writing one .git corrupt it — nothing was written`);
    return own === 'local' ? settledNow(await born(folder, o.what, { state: o.state, unasked: 'line', ...keyOn(o.by, o.state) })) : null;
  };

  /** The project the line asks for, made by this offer's own birth (`made-project.ts`). */
  const projects = createMade({ ...d, born, probed, unread: saidOf });

  const raise = async (folder: string, by: Asked): Promise<Result<Raised, string>> => {
    if (by.anew === true) return projects.anew(folder, by);
    // A repo has nothing to be asked, and saying so is no failure. Nor is a folder git could not answer about:
    // "set it up" over a project git was merely slow on is the one card that must never go up.
    const asked = await d.stateOf(folder);
    if (!asked.ok) return asked;
    const state = asked.value;
    if (state === 'repo') return settledNow(ok(''));
    // The cheap guard first: the walk that answers the size cap is the expensive thing the cap exists to avoid,
    // and the probe below is more expensive still. Neither runs for a folder that can never be offered.
    // The **place** half of the refusal has already been answered, at the pick (`createPrepare`) — a folder in
    // home or on a whole disk is never added at all. What is left here is the **shape** half: a folder holding
    // repos of its own, and a folder holding more than the cap. Both are fine to be in and only wrong to
    // commit, which is why they are refusals of `set it up` and not of joining the room (§4b).
    // The place before the walk, which is the one guard that reads nothing but the folder and home: counting the
    // home folder opened `~/Desktop` and `~/Documents`, and on macOS an open there can wait for ever on a privacy
    // prompt nobody is shown — a thread of the file pool held for good, and a process that could not exit (E75,
    // 2026-09-26). Resolving `/home` for the comparison was the same wait on the daemon's own thread (run 12).
    const away = projects.elsewhere(folder, by);
    if (away !== null) return away;
    const early = refusedInit(folder, { home: d.home, files: await countFiles(folder), cap: INIT.maxFiles });
    if (early !== null) return err(early);
    const what = await probed(folder);
    // Nested repos are only knowable once git has looked, so the guard is asked twice — the second time with
    // what the probe found.
    const late = refusedInit(folder, { home: d.home, files: 0, cap: INIT.maxFiles, nested: what.nested });
    if (late !== null) return err(late);
    // A folder git could not be read at all is not an empty one, and must never be treated as one: the probe
    // failing used to mean `takes: 0`, which took the branch below and committed everything (R20 review).
    if (!what.probed) return err(saidOf(shorten(folder, d.home), what.failure));
    // **The mode decides who is asked** (row 12; the reference CLI's own rule). Where nobody is — the dial at
    // full-auto as asked for — the folder is set up on the line and the line says so; everywhere else the card. One
    // exception on every dial: a secret the ignore file would not keep out is the one thing nobody may commit for you
    // (bugs.md row 4), so the ⚠ card stands whatever the dial says.
    const risky = warns(what);
    const unasked = risky ? null : await unaskedFor(folder, { state, what, nobody: by.nobody === true, by });
    if (unasked !== null) return unasked;
    const card = cardFor(shorten(folder, d.home), what, state, by.why);
    // The card goes up here, and this resolves *now* — the caller learns a card exists without waiting for
    // somebody to answer it. What the answer turns out to be rides on `settled`. `dialTakes`: the dial reaching
    // full-auto under it takes it down and the folder is made (row 11's `unask`), except the ⚠ card, which is yours.
    // The ⚠ card is in the call's turn: its stop takes it down as a no, and nothing is written (the owner, 2026-11-30).
    const answer = d.asker.ask(card.text, card.options, { kind: 'question', id: initCardId(folder), repo: folder, consequences: card.consequences, ...heldBy({ risky }), ...callOf(by) });
    // **The birth is the card's, not the turn's**: a yes given after the turn that raised the card was stopped ran inside
    // that turn's stopped scope. The first commit's git calls were refused ("planned work stopped for shutdown"), which
    // left a `.git` with no commit and no word of a birth (found 2026-11-28).
    return ok({ asked: true, settled: answer.then((said) => withoutCancellation(() => answered(folder, what, state, said))) });
  };

  /** **Kept until its card is answered**, not only until it is raised: a second filing for the folder meanwhile — a
   *  second delegate call of the same reply, another client — joins the card that is up. One raised over it took its
   *  place in the asker (`ask.ts`, one card per id), and the first call waited for an answer that never came. */
  const kept = (key: string, raising: Promise<Result<Raised, string>>): Promise<Result<Raised, string>> => {
    // Let go the moment the answer lands, ahead of everyone waiting on it: whoever asks next gets a card of their own.
    const gone = (): void => { open.delete(key); };
    void raising.then((r) => { if (r.ok) void r.value.settled.then(gone, gone); else gone(); }, gone);
    return raising;
  };

  /** The key a filing joins on: the folder, and — where it asks for a project, a person's line where no project lives or
   *  that line's key, or the line hashed. The git card is the folder's: every line waits on the one birth. */
  const keyOf = (key: string, by: Asked): string => (by.words !== undefined && startsProject(key, d.home) ? `${key}\n${by.line ?? hashOf(by.words[0] ?? '')}` : key);

  /** This filing told where its line goes, with every other filing of the line: at once, where it is known already. */
  const told = (entry: Open, by: Asked): void => {
    if (by.made === undefined) return;
    if (entry.at === null) entry.told.add(by.made);
    else by.made(entry.at);
  };

  // Keyed on the spelling the attachment will be keyed on (`repoKey`): `serve.ts` passes a cwd off the wire, and
  // `/path` and `/path/` would otherwise be two keys — two cards, and two `git init` races that `born.ts`'s own
  // memo (keyed the same way) would not catch either. The same spelling rides on `repo.initialised.folder`, so
  // the attachment map and the client's `born` handling compare like with like.
  const offer: Offer = async (folder, by = {}) => {
    const key = repoKey(folder);
    const joined = keyOf(key, by);
    const up = open.get(joined);
    if (up !== undefined) {
      told(up, by);
      return up.raising;
    }
    const entry: Open = { told: new Set(), at: null, raising: Promise.resolve(err('')) };
    told(entry, by);
    const fanned: Asked = { ...by, made: (at) => { entry.at = at; for (const each of entry.told) each(at); } };
    entry.raising = kept(joined, raise(key, fanned));
    open.set(joined, entry);
    return entry.raising;
  };
  return Object.assign(offer, { making: (folder: string) => making.has(folder) });
};

/** What the model hears when it asks again on the turn the person answered — and what the person reads on the
 *  tool's own row, so it is one sentence that holds for both: the fact, and where the way back is. */
export const ANSWERED_THIS_TURN = 'already answered on the card this turn — not asked again. nothing runs in this folder until it is a repo; say so, and /init offers again when they want it';

/** The offer as the model's doors see it (`front.ts`): **a "no" holds for the turn it was said in.** The front's
 *  own `git init` raised the same card two seconds after the person declined its delegate — asked twice for one
 *  line, the second time by the thing they had just answered (the owner, 2026-09-21). Any card answered without a
 *  birth holds — a decline, and a failed birth's `not now` alike. The person's own `/init` never comes through
 *  here and asks whenever they want; a new turn is a new question. */
export const heldOffer = (offer: Offer, turn: () => string): Offer => {
  let held = { turn: '', folders: new Set<string>() };
  // The call it holds up goes on with it: dropped here, the delegate's row read `running 1m49s` under the git card it
  // waited on (the first-time walk, 2026-11-28).
  return async (folder, by) => {
    const key = repoKey(folder);
    if (held.turn !== turn()) held = { turn: turn(), folders: new Set<string>() };
    const { folders } = held;
    if (folders.has(key)) return ok({ asked: false, settled: Promise.resolve(err(ANSWERED_THIS_TURN)) });
    const raised = await offer(folder, by);
    if (raised.ok && raised.value.asked) {
      void raised.value.settled.then((r) => {
        if (!r.ok) folders.add(key);
      });
    }
    return raised;
  };
};
