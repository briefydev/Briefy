// Shadow mode (part E item 3, split 3 of 3): full-auto asked for is not full-auto in force.
//
// **Since 2026-09-14 shadow asks nobody** (the owner: "if i am running in fully auto mode why is it asking me … that
// was the whole point of shadow mode"). The dial at full-auto, confirmed or not, raises no card for a worker's
// question, a permission, a pre-start question or a ceiling (`never.ts nobodyAskedFor`); the supervisor answers or
// parks and the digest says so. What is still in force below the dial is what a worker may do (`inForce`) and what
// merges on its own.
//
// **The switch is one card, not twenty** (T69, the owner: *"i wanted a mode which once i switch i can leave the
// entire task and entire responsibility on it"*). Splits 1 and 2 built a supervisor that answers a worker instead
// of the owner, and split 3 offered the switch only after twenty of the owner's own answers could be set beside
// the supervisor's. Since shadow stopped raising cards nothing writes a `shadow.compared` row, so a repo that had
// not already earned its twenty **could never earn them** — the owner moved the dial, read `full-auto`, and the
// disposition quietly went on holding every finished task, because `inForce` was still `auto-edits` underneath.
// A gate nothing can ever open is not a gate; it is a dial that lies.
//
// So the offer stands the moment full-auto is asked for on a real repo, and the owner takes it in one sentence —
// the card `dialledIn` raises the moment the dial reaches full-auto, or `↵` in the dial dialog, which is the same
// call. The rate is **still printed** wherever rows exist: a repo that went through the old shadow keeps what it
// measured, and the line says so. What the count no longer does is decide.
//
// **The state is derived, never stored.** One bit persists — whether this repo's owner has confirmed — and the
// state is that bit and the dial. A stored state machine is a state machine that can disagree with the dial, and
// the one thing this item cannot afford is a screen that says `shadow` while a worker acts unasked.
//
// **The count lives in the event log**, so it survives a restart and survives the owner dialling away and back.
// There is exactly one function that counts those events and one that prints a rate from the counts, because the
// digest and the dial dialog both print it and two readings of one number disagree in front of the owner on the day
// it matters (R7).
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import type { Profile } from './modes.js';
import { err, ok, type Result } from '../core/result.js';

/** Where a repo stands with full-auto. `off` is every other dial position; `shadow` is full-auto asked for and
 *  not yet in force; `live` is full-auto in force because the owner confirmed it with the rate on screen. */
export type ShadowState = 'off' | 'shadow' | 'live';

/** How far back the rate looks. Deliberately long: a repo that has been through the old shadow keeps its
 *  history, and an owner who dials away and back reads the same number they left. */
const WINDOW = 200;

/** What the supervisor was measured against, per card. `agreed` and `differed` are the rate; `unclear` is
 *  everything the two answers could not honestly be compared on, and it is **counted and shown** rather than
 *  quietly scored either way. */
type Verdict = 'agreed' | 'differed' | 'unclear';

/** **The state, from the dial and the one stored bit.** Nothing else decides it. */
export const shadowState = (o: { readonly profile: Profile; readonly confirmed: boolean }): ShadowState =>
  o.profile !== 'full-auto' ? 'off' : o.confirmed ? 'live' : 'shadow';

/** **The dial a folder starts on: full-auto, in force** (the owner, 2026-12-04: "make briefy full auto a default
 *  now"). A folder whose dial nobody has moved is on `DEFAULT_PROFILE` and counts as switched on, so it is never in
 *  shadow; money, secrets and anything outward still ask. A dial someone moved is theirs: back at full-auto after
 *  another position, it is switched on by the one card as before. */
export const DEFAULT_PROFILE: Profile = 'full-auto';

/** Whether full-auto is switched on for this folder: taken on the card, or never moved off the default. A boot told
 *  to start elsewhere (`BootOptions.dial`) is not on the default. */
export const switchedOn = (c: { readonly dials: Readonly<Record<string, string>>; readonly fullAuto: readonly string[] }, folder: string, onDefault = true): boolean =>
  folder !== '' && (c.fullAuto.includes(folder) || (onDefault && c.dials[folder] === undefined));

/** **What actually runs while the owner is still deciding.** Full-auto asked for is not full-auto in force, so
 *  everything that reads the dial to decide what a worker may do reads this instead — the permission gate, the
 *  pool, the disposition. `auto-edits` is what it falls back to: the dial's old default and the position
 *  full-auto is one step past, so a repo in shadow behaves as the position below it rather than as whatever it
 *  happened to be on before, which nothing records and nobody could predict.
 *
 *  The **dial still says `full-auto`**, because that is what the owner asked for and a dial that silently
 *  snapped back would be a dial that lied. What the dial does not say by itself is that it is not in force —
 *  that is `shadowState`. The dial dialog carries it, and so do the daemon's words for the dial (`dialSaid`); the
 *  status bar's dial item does not, and draws the position alone, so it says `full-auto` in shadow (R20 pass 6, third
 *  review; routed, since `ui/status.ts` is the ui's). */
export const inForce = (profile: Profile, state: ShadowState): Profile => (state === 'shadow' ? 'auto-edits' : profile);

/** **One state, one sentence** (the sixth walk, 2026-11-29): "not yet" was answered "full-auto is not switched on — nobody
 *  is asked…", and `/status` right after said "shadow: the supervisor answers for you · nothing merges on its own · can
 *  switch on", and a held task a third thing. The hold on a row, the `not yet` answer, and `/status`, `/mode` and the dial
 *  dialog (`agreementLine`) all say this; a row names the work its `/merge` lands. */
const notSwitchedOn = (id = ''): string => `not switched on: finished work waits for your /merge${id === '' ? '' : ` ${id}`} · /mode, then ↵ switches it on`;

/** **Finished work shadow holds, said where it waits** (2026-10-28): g174, g162 and g164 sat done for hours under a dial
 *  that read full-auto, and no line anywhere said they waited for a /merge — the dial that lies, by another door.
 *  **On its row, never as news** (the sixth walk, 2026-11-29): the done line has already offered `/merge N`, and the hold
 *  said again as news — "not taken — …", then "not taken — /merge 15 lands it" with its reason cut — was the same next
 *  step twice (`front-wake.ts`, rule 1). So the disposition writes it on the task's or the goal's row alone. */
export const heldInShadow = (id: string): string => `full-auto ${notSwitchedOn(id)}`;

/** What the rate is read from, and everything the owner needs to read it honestly. Counts only: the one percentage
 *  printed is `measured`'s, from these (R20 pass 6, third review: a stored 0–1 rate beside it had no reader left). */
export type Agreement = {
  /** Cards the owner answered in shadow. */
  readonly answered: number;
  /** …of which these two could be compared at all, and together they are what the rate is taken from. */
  readonly agreed: number;
  readonly differed: number;
  /** …and these could not. Never counted as agreement, never dropped from the count. */
  readonly unclear: number;
  /** How many different rule sets this run spans. More than one means a rule was filed while it was running. */
  readonly ruleSets: number;
};

const PERCENT = 100;

/** The answers the rate is made of: the two that could be compared. */
const judged = (a: Pick<Agreement, 'agreed' | 'differed'>): number => a.agreed + a.differed;

/** **A folder that is not a git repo** is `''`, and `''` is every such folder at once. `recent` under it reads
 *  every repo's rows (`memory/store.ts`) and the confirmation list keyed by it would hold one confirm for all of
 *  them — while no worker runs there, so no answer is ever its own (R20 pass 6, filed). Nothing is counted there
 *  and nothing can be switched on, and the line says why rather than offering a switch that would mean nothing. */
const NO_REPO = '';
const NO_REPO_LINE = 'shadow: not a git repo, so no worker runs and nothing can be switched on';

/** **The one place the log is counted** (R7). The digest and the dial dialog print the rate off it, and the switch is
 *  offered off it — three readers, one reading, or they disagree in front of the owner on the day it matters. */
export const agreementIn = (store: Pick<Store, 'recent'>, repo: string): Agreement => {
  const rows = repo === NO_REPO ? null : store.recent(['shadow.compared'], WINDOW, repo);
  const seen = rows?.ok === true ? rows.value.flatMap((e) => (e.type === 'shadow.compared' ? [e] : [])) : [];
  const count = (v: Verdict): number => seen.filter((e) => e.verdict === v).length;
  const [agreed, differed, unclear] = [count('agreed'), count('differed'), count('unclear')];
  return { answered: seen.length, agreed, differed, unclear, ruleSets: new Set(seen.map((e) => e.rules)).size };
};

/** May the switch be offered? Everywhere but a folder git has never seen (T69). It used to rest on twenty
 *  compared answers, which nothing writes any more — so the condition it tested could never become true, and the
 *  only thing it gated was the owner's own decision about their own repo. The one place it is still `false` is
 *  `NO_REPO`, where no worker runs and there is nothing to switch on. */
export const mayConfirm = (repo: string): boolean => repo !== NO_REPO;

/** **Only a worker's questions are compared, and the line says so** (R20 pass 6, filed). The rate is
 *  the owner's answers set beside the supervisor's would-be ones, and only a worker's question is raised with one on
 *  it (`answers.ts`). A permission card in shadow carries none: "never ask me" is kept out of the gate there as it is
 *  kept out of the answerer, and under the dial in force the gate asks its judge for no verdict (R20 pass 6, third
 *  review; `boot-wires.test.ts` pins the one reading both are handed). So the rate says nothing of how the supervisor
 *  would decide a permission request once the switch is on, and the line says so rather than let it stand for that. */
const NOT_PERMISSIONS = 'permissions not counted';

/** What comes next. The dialog's own button says the same thing (`↵ switch full-auto on`), and it may run past
 *  the dialog's edge for that reason. There is no other branch since T69: the switch is always there to take. */
const NEXT = 'can switch on';

/** What shadow is, before any rate: what still waits on the owner is the merge — until they take the switch, which is
 *  the rest of the line (`notSwitchedOn`). */
const NOTHING_YET = notSwitchedOn();

/** **What the switch is taken on**: the rate, and what is left out of it — the one place the percentage is computed
 *  (R7), from the counts `Agreement` holds. It leads the line because the dial dialog cuts each row at its own edge
 *  (76 columns), and the permission note and a countdown past the cut were never on screen where the switch is taken
 *  (R20 pass 6 review). Its words are held short enough to be drawn whole at any count the window holds;
 *  `shadow.test.ts` renders the dialog to keep it so.
 *
 *  It never prints a percentage it cannot stand behind: with nothing compared it says so, because `0%` would
 *  read as "the supervisor was wrong every time" when what happened is that no card could be judged. And it is
 *  never rounded up: rounded, 199 of 200 read `100%` beside one that differed, on the line the switch is offered
 *  with (R20 pass 6, second review). Down is the side an owner deciding to trust it can afford to be wrong on, and
 *  it is taken from the counts, since the rate in floating point floors 29 of 100 to `28%`. */
const measured = (a: Agreement): string => {
  const compare = judged(a);
  if (compare === 0) return `none of ${String(a.answered)} could be compared yet`;
  const rate = `agreed ${String(a.agreed)} of ${String(compare)} (${String(Math.floor((a.agreed * PERCENT) / compare))}%)`;
  return [rate, NOT_PERMISSIONS, a.unclear === 0 ? '' : `${String(a.unclear)} unclear`].filter((part) => part !== '').join(', ');
};

/** **The sentence the owner reads, wherever they read it.** Built from `Agreement` and nowhere else, so the
 *  digest and the dial dialog cannot come to say different things about the same run. A rule change is last: it is
 *  the one note that does not fit the dialog beside the rest, and it is whole in `/mode` and `/decisions`. */
export const agreementLine = (a: Agreement): string => {
  if (a.answered === 0) return NOTHING_YET;
  const rules = a.ruleSets > 1 ? ` · your rules changed ${String(a.ruleSets - 1)}× while this ran, so it is not one clean run` : '';
  return `shadow: ${measured(a)} · ${NEXT}${rules}`;
};

/** **The digest's own line, or nothing.** A repo not in shadow has no rate to report, and a digest that printed
 *  one for every repo is a digest nobody reads. Off `shadowStatus` like every other surface, so the sentence
 *  the owner reads in `/decisions` is the sentence the dial dialog offers the switch with (R7). */
export const shadowDigestLine = (store: Pick<Store, 'recent'>, repo: string, state: ShadowState): string => shadowStatus(store, repo, state).line;

/** What the client is told about this repo's run. The dial dialog draws it and the key that takes the switch reads it
 *  (`keymap-dialogs.ts`); nothing on the status bar reads it yet (R20 pass 6, third review, routed). */
export type ShadowStatus = { readonly state: ShadowState; readonly line: string; readonly mayConfirm: boolean };

/** **The dial said in words**, with where this repo's full-auto stands. Two callers: `front-self.ts` modeText, which
 *  `/mode`, `/status` and a question about the mode all answer with, and `/mode <position>`, which says the position
 *  it was just moved to. The word alone is the dial as asked for, so a repo in shadow answered `mode full-auto` and
 *  read as full-auto in force everywhere but the dialog. The dialog's own sentence rides with it, off the same
 *  `ShadowStatus`, so the two cannot disagree (R20 pass 6, filed; R7). `off` and `live` have no line, and add nothing.
 *
 *  **On the dial's own line, never under it**: a question about the dial is a question about Briefy's own state,
 *  and that is answered in one line (P8, gated by E78) — the second line broke it wherever the repo was in shadow,
 *  and E78 asks only at auto-edits, so nothing caught it (R20 pass 6, second review). */
export const dialSaid = (said: string, status: ShadowStatus): string => (status.line === '' ? said : `${said} — ${status.line}`);

/** **The owner takes the switch** — the only way shadow ever ends, and one act of the person's own: ↵ on full-auto in the
 *  dial, or `/mode full-auto` typed at their own composer (the owner, 2026-11-30: no card for it). The chat's act, an
 *  agent's line and a script's only move the dial (`front.ts commandOn`). Refused **here** where there is no repo: a client
 *  is a different process and may be an older build than the daemon it is talking to (R17). `keep` is what makes it
 *  stick — the one bit this whole state machine is derived from. What the person just took on is said once, in the words
 *  the disposition will act in (T69). */
const TAKEN = 'Full-auto is on for this repo. Finished work that the project’s own checks pass and a fresh review clears merges itself. Work no project check covers yet, and money, secrets and anything outward, still wait for you. /mode auto-edits takes it back.';

const takeSwitch = async (o: { readonly state: ShadowState; readonly repo: string; readonly read: () => Agreement; readonly keep: () => Promise<void> }): Promise<Result<string, string>> => {
  if (o.state !== 'shadow') return err('full-auto is not in shadow here, so there is nothing to confirm');
  const offered = inShadow(o.read(), o.repo);
  if (!offered.mayConfirm) return err(offered.line);
  await o.keep();
  return ok(TAKEN);
};

/** A repo in shadow, off one reading of its log. */
const inShadow = (a: Agreement, repo: string): ShadowStatus => ({ state: 'shadow', line: repo === NO_REPO ? NO_REPO_LINE : agreementLine(a), mayConfirm: mayConfirm(repo) });

/** **Where this repo's run stands**, off one reading of its log when it is in shadow and none when it is not. */
export const shadowStatus = (store: Pick<Store, 'recent'>, repo: string, state: ShadowState): ShadowStatus =>
  state === 'shadow' ? inShadow(agreementIn(store, repo), repo) : { state, line: '', mayConfirm: false };

/** **Everything the dial does about shadow, in one place.** What this repo's state is worth saying, what every
 *  client is told when it moves, and what taking the switch means. `boot.ts` keeps only the two things a boot
 *  alone can know — the file the one bit is written to, and the pool that has to hear the dial in force — and
 *  nothing else about shadow lives there, which is what stops the state machine growing a second reading. */
export const dialledIn = (o: {
  readonly store: Pick<Store, 'recent'>;
  readonly bus: EventBus;
  readonly repo: string;
  readonly profile: () => Profile;
  readonly state: () => ShadowState;
  /** Write the one bit down. Everything else about the state is derived from it and the dial. */
  readonly keep: () => Promise<void>;
  /** Tell the worker pool the dial **in force**: a worker spawned in shadow is spawned under the position below,
   *  because the vendor CLI's own permission mode is set from it and a worker handed `full-auto` acts on it
   *  whatever briefy's own gate says afterwards. */
  readonly pool: (p: Profile) => void;
}): { readonly status: () => ShadowStatus; readonly set: (p: Profile) => void; readonly confirm: () => Promise<Result<string, string>>; /** Let go of the bus: an attachment dropped for a stale folder must not keep re-saying a dead dial's rate on the bus its replacement uses (2026-09-15). */ readonly stop: () => void } => {
  const status = (): ShadowStatus => shadowStatus(o.store, o.repo, o.state());
  const said = (): void => {
    o.bus.emit({ type: 'shadow.changed', ...status() });
  };
  const set = (p: Profile): void => {
    o.pool(inForce(p, o.state()));
    // Two events because they are two facts: what the owner asked for, and where this repo's run stands.
    o.bus.emit({ type: 'profile.changed', profile: p });
    said();
  };
  // A worker's question answered in shadow moves the rate, so the dialog has to hear about it.
  const off = o.bus.subscribe((e) => {
    if (e.type === 'shadow.compared') said();
  });
  const keep = async (): Promise<void> => {
    await o.keep();
    set(o.profile());
  };
  const confirm = (): Promise<Result<string, string>> => takeSwitch({ state: o.state(), repo: o.repo, read: () => agreementIn(o.store, o.repo), keep });
  return { status, set, confirm, stop: off };
};
