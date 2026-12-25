// Shadow mode: full-auto asked for is not full-auto in force until the owner takes the switch.
//
// Shadow asks nobody: the dial at full-auto, confirmed or not, raises no card for a worker's question, a permission, a
// pre-start question or a ceiling (`never.ts nobodyAskedFor`). What stays below the dial is what a worker may do
// (`inForce`) and what merges on its own.
//
// The switch is one card, offered the moment full-auto is asked for on a real repo: nothing writes a `shadow.compared`
// row now, so an offer that waited on a count of them could never be made. The rate is still printed where a repo has
// rows, and it decides nothing.
//
// The state is derived, never stored: the one bit kept is whether this repo's owner confirmed, so the state can never
// disagree with the dial. The count lives in the event log, read by one function, so every surface that prints the
// rate prints the same number.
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

/** **The dial a folder starts on: full-auto, in force**. A folder whose dial nobody has moved is on `DEFAULT_PROFILE` and counts as switched on, so it is never in
 *  shadow; money, secrets and anything outward still ask. A dial someone moved is theirs: back at full-auto after
 *  another position, it is switched on by the one card as before. */
export const DEFAULT_PROFILE: Profile = 'full-auto';

/** Whether full-auto is switched on for this folder: taken on the card, or never moved off the default. A boot told
 *  to start elsewhere (`BootOptions.dial`) is not on the default. */
export const switchedOn = (c: { readonly dials: Readonly<Record<string, string>>; readonly fullAuto: readonly string[] }, folder: string, onDefault = true): boolean =>
  folder !== '' && (c.fullAuto.includes(folder) || (onDefault && c.dials[folder] === undefined));

/** **What actually runs while the owner is still deciding**, read by everything that decides what a worker may do:
 *  the permission gate, the pool, the disposition. A repo in shadow acts as the position below full-auto, never as
 *  whatever it was on before, which nothing records. The dial still says `full-auto`, as asked for; the dial dialog
 *  and the daemon's words for the dial (`dialSaid`) say it is not in force. */
export const inForce = (profile: Profile, state: ShadowState): Profile => (state === 'shadow' ? 'auto-edits' : profile);
/** Whether full-auto is what runs, off the tasks' own dial. */
export const fullAutoOn = (tasks: { readonly profile: () => Profile; readonly shadow: () => { readonly state: ShadowState } }): boolean => inForce(tasks.profile(), tasks.shadow().state) === 'full-auto';

/** **One state, one sentence**: the hold on a row, the `not yet` answer, and `/status`, `/mode` and the dial dialog
 *  (`agreementLine`) all say this, so none of them contradicts another; a row names the work its `/merge` lands. */
const notSwitchedOn = (id = ''): string => `not switched on: finished work waits for your /merge${id === '' ? '' : ` ${id}`} · /mode, then ↵ switches it on`;

/** **Finished work shadow holds, said where it waits**: on the task's or the goal's row alone, never as news, since the
 *  done line has already offered `/merge N` and news would say the same next step twice (`front-wake.ts`). */
export const heldInShadow = (id: string): string => `full-auto ${notSwitchedOn(id)}`;

/** What the rate is read from, and everything the owner needs to read it honestly. Counts only: the one percentage
 *  printed is `measured`'s, from these. */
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

/** **A folder that is not a git repo** is `''`, and `''` is every such folder at once: `recent` under it reads every
 *  repo's rows, and one confirm would stand for all of them. Nothing is counted or switched on there, and the line says why. */
const NO_REPO = '';
const NO_REPO_LINE = 'shadow: not a git repo, so no worker runs and nothing can be switched on';

/** **The one place the log is counted**: the digest, the dial dialog and the switch read it, so they cannot disagree. */
export const agreementIn = (store: Pick<Store, 'recent'>, repo: string): Agreement => {
  const rows = repo === NO_REPO ? null : store.recent(['shadow.compared'], WINDOW, repo);
  const seen = rows?.ok === true ? rows.value.flatMap((e) => (e.type === 'shadow.compared' ? [e] : [])) : [];
  const count = (v: Verdict): number => seen.filter((e) => e.verdict === v).length;
  const [agreed, differed, unclear] = [count('agreed'), count('differed'), count('unclear')];
  return { answered: seen.length, agreed, differed, unclear, ruleSets: new Set(seen.map((e) => e.rules)).size };
};

/** May the switch be offered? Everywhere but `NO_REPO`, where no worker runs and there is nothing to switch on. */
export const mayConfirm = (repo: string): boolean => repo !== NO_REPO;

/** **Only a worker's questions were compared, and the line says so**: a permission card in shadow carried no would-be
 *  answer, so the rate says nothing of how a permission request would be decided. */
const NOT_PERMISSIONS = 'permissions not counted';

/** What comes next. The dialog's own button says the same thing (`↵ switch full-auto on`), so it may run past the
 *  dialog's edge. The switch is always there to take. */
const NEXT = 'can switch on';

/** What shadow is, before any rate: what still waits on the owner is the merge — until they take the switch, which is
 *  the rest of the line (`notSwitchedOn`). */
const NOTHING_YET = notSwitchedOn();

/** **The rate, and what is left out of it**: the one place the percentage is computed, from the counts. It leads the
 *  line because the dial dialog cuts each row at its edge, and its words are short enough to be drawn whole there
 *  (`shadow.test.ts` renders the dialog). With nothing compared it says so, as `0%` would read as wrong every time;
 *  and it is floored from the counts, never rounded up, so 199 of 200 never reads `100%`. */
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

/** **The digest's own line, or nothing**: a repo not in shadow has no rate to report. Off `shadowStatus`, so `/decisions`
 *  says what the dial dialog offers the switch with. */
export const shadowDigestLine = (store: Pick<Store, 'recent'>, repo: string, state: ShadowState): string => shadowStatus(store, repo, state).line;

/** What the client is told about this repo's run. The dial dialog draws it and the key that takes the switch reads it
 *  (`keymap-dialogs.ts`). */
export type ShadowStatus = { readonly state: ShadowState; readonly line: string; readonly mayConfirm: boolean; /** The position was last moved from another client: work with no sandbox reads it as `ownDial` does. */ readonly elsewhere?: true | undefined };

/** **The dial said in words**, with where this repo's full-auto stands, for `front-self.ts modeText` and `/mode
 *  <position>`: the word alone is the dial as asked for, and would read as full-auto in force in shadow. The dialog's
 *  sentence rides with it off the same `ShadowStatus`, on the dial's own line, since a question about Briefy's own
 *  state is answered in one line. `off` and `live` have no line. */
export const dialSaid = (said: string, status: ShadowStatus): string => (status.line === '' ? said : `${said} — ${status.line}`);

/** **The owner takes the switch** — the only way shadow ends, and an act of the person's own: ↵ on full-auto in the dial,
 *  or `/mode full-auto` typed at their own composer. The chat's act, an agent's line and a script's only move the dial
 *  (`front.ts commandOn`). Refused here where there is no repo, since a client may be an older build than the daemon.
 *  `keep` writes the one bit; what the person took on is said once, in the words the disposition acts in. */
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
  /** Whether the user last set the position at this machine. */
  readonly here: () => boolean;
  /** Write the one bit down, and whether the user took the switch at this machine. */
  readonly keep: (by: { readonly here: boolean }) => Promise<void>;
  /** Tell the worker pool the dial **in force**: a worker spawned in shadow is spawned under the position below,
   *  because the vendor CLI's own permission mode is set from it and a worker handed `full-auto` acts on it
   *  whatever briefy's own gate says afterwards. */
  readonly pool: (p: Profile) => void;
}): { readonly status: () => ShadowStatus; readonly set: (p: Profile) => void; readonly confirm: (by?: { readonly here: boolean }) => Promise<Result<string, string>> } => {
  const status = (): ShadowStatus => ({ ...shadowStatus(o.store, o.repo, o.state()), ...(o.here() ? {} : { elsewhere: true }) });
  const said = (): void => {
    o.bus.emit({ type: 'shadow.changed', ...status() });
  };
  const set = (p: Profile): void => {
    o.pool(inForce(p, o.state()));
    // Two events because they are two facts: what the owner asked for, and where this repo's run stands.
    o.bus.emit({ type: 'profile.changed', profile: p });
    said();
  };
  const keep = async (by: { readonly here: boolean }): Promise<void> => {
    // Said whether or not it could be saved: where the dial was set has changed for the workers running now.
    await o.keep(by).finally(() => { set(o.profile()); });
  };
  const confirm = (by = { here: false }): Promise<Result<string, string>> => takeSwitch({ state: o.state(), repo: o.repo, read: () => agreementIn(o.store, o.repo), keep: () => keep(by) });
  return { status, set, confirm };
};
