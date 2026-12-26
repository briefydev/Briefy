// What the settings dialog holds (2026-10-01; the owner: "show all briefy settings … extremely nice and extremely
// helpful … no confusion at all"): the kinds of row, what each reads, and the two doors a change goes through. The
// rows themselves are `settings-rows.ts`; `screens/settings-dialog.ts` lays them out and `settings-keys.ts` answers
// the keys. Three rules keep the dialog clear, and every row here is written to them:
//
//  · **Every value is on screen.** Two, three or four choices are all shown, the one in force in green; a longer list
//    — a model — shows the one in force and opens the list it comes from. Nothing has to be opened to be read.
//  · **One key per job, the same on every row.** ←→ change, ↑↓ move, tab the next tab, / search, esc close; and ↵ does
//    the one thing the legend says for the row you are on — its verb is written on the row itself.
//  · **Where it holds is written on the group**: `this project · <name>`, `every project`, `every window`, `this window`.
//
// **None of these is a second way to change a setting** (the repo's first rule). A choice runs the command a typed
// line runs, answered by the same table with no turn (`settings.set`, `harness/settings-handlers.ts`) — or the dial's
// own call, or the client's own switch. A row whose answer is a card, a link or a list runs its line in the
// conversation, where the answer can be read. A ceiling, the branch work lands on and a server of yours are typed in
// the row itself — never a line left in the composer (task row 127) — and kept as the line that sets them, quietly.
import type { BrowserState } from '../browser/protocol.js';
import type { FrontListResult, SettingsKeep, SettingsView } from '../core/rpc.js';
import type { SettingPatch } from '../core/setting.js';
import type { Theme } from '../core/theme.js';
import type { Command, Ui } from './keymap.js';

/** Everything a row reads: the daemon's answer (`settings.get`, null until it comes) and what this client holds. */
/** The wheel as this window is set (the look tab; the owner, 2026-11-11), part of the client's own state: the rows
 *  one notch moves — absent is the desktop's own step, `UI.wheelLines` — and whether a long, fast spin gathers
 *  pace (`engine/wheel.ts BOOST`) — absent is on. */
export type WheelSet = { readonly wheelRows?: number; readonly wheelBoost?: boolean };

export type SettingsInput = {
  readonly view: SettingsView | null;
  readonly theme: Theme;
  readonly ui: Pick<Ui, 'marks' | 'profile' | 'shadow' | 'motion' | 'details' | 'mouse' | 'wheelRows' | 'wheelBoost'> & Partial<Pick<Ui, 'settings'>>;
  /** Why motion is held off whatever this window's switch says — `BRIEFY_MOTION=off`, a screen reader — or ''. */
  readonly still?: string;
  readonly fronts: FrontListResult | null;
  readonly browser: BrowserState | null;
  /** The relay answers (`relay.changed`): a phone can reach this daemon now. */
  readonly relay: boolean;
  /** A phone watches through it. */
  readonly phone: boolean;
  /** The folder this client is attached to: what `this repo` is. */
  readonly folder: string;
  readonly now: number;
};

/** How a value reads: in force and well (green), off or nothing yet (quiet), wrong (red), or a plain fact. Colour is
 *  never the only signal — the word says it too. */
export type Tone = 'good' | 'quiet' | 'bad' | 'plain';
export type Shown = { readonly text: string; readonly tone: Tone; /** A quiet word after the value: where it comes from. */ readonly detail?: string };

type Named = {
  /** Stable: what a test and a search result are keyed by. */
  readonly id: string;
  readonly name: string;
  /** What the setting is for, in one line: the first thing said under the list while the bar is on the row. */
  readonly help: string;
  /** The third line under the list (2026-12-12, the owner: "extremely precise"): when a change applies, after the
   *  default where the row has one — `Default: on · applies to the next task`, as the coding CLIs' `Manual (default)`. */
  readonly applies?: string | ((s: SettingsInput) => string);
  /** What `?` adds to the help and the value: the edge a row does not say in its three lines. */
  readonly details?: string | ((s: SettingsInput) => string);
  /** Whether the row is on screen: a row that can do nothing in the setup in force is not (Codex hides what does not
   *  apply; the Codex weekly rows with the shared sign-in). Absent is always. */
  readonly shows?: (s: SettingsInput) => boolean;
};

export type Choice = { readonly word: string; readonly label: string };

/** A small set of choices, all on the row: ←→ and ↵ move among them, and a click on one takes it. */
export type ChoiceRow = Named & {
  readonly kind: 'choice';
  readonly choices: readonly Choice[];
  /** The word in force, or '' before the daemon has answered. */
  readonly current: (s: SettingsInput) => string;
  readonly choose: (word: string, s: SettingsInput) => readonly Command[];
  /** The second line under the list: what the word in force means. */
  readonly means: (word: string, s: SettingsInput) => string;
  /** Whether the row sets this project's own value: once changed it does for as long as the dialog is open, though the
   *  project then keeps none. */
  readonly here?: (s: SettingsInput) => boolean;
  /** ↵ where it means more than "the next one": the dial's `switch full-auto on`, when the daemon offers it. */
  readonly enter?: (s: SettingsInput) => { readonly verb: string; readonly commands: readonly Command[] } | null;
  /** Briefy's own choice where you made none (2026-12-12, the owner: "extremely vague"): the help line says it, and a
   *  row set to another is marked, as Gemini CLI's and VS Code's settings mark what you changed. */
  readonly standard?: string;
  /** Why the environment holds the row at its value — `BRIEFY_MOTION=off` — or ''. Held, a key changes nothing and the
   *  row is not marked as changed by you. */
  readonly held?: (s: SettingsInput) => string;
  /** Why the choice in force does nothing in this project, in a few words beside the choices, or ''. The row still
   *  changes, unlike a held one: its value holds for other projects. */
  readonly idle?: (s: SettingsInput) => string;
};

/** Whether a choice row holds a word other than its default: what the row's mark says. */
export const changed = (row: SettingRow, s: SettingsInput): boolean => row.kind === 'choice' && row.standard !== undefined && (row.held?.(s) ?? '') === '' && ![row.standard, ''].includes(row.current(s));

/** One value and one act: a model opens its list, a door connects or shows itself. */
export type GoRow = Named & {
  readonly kind: 'go';
  readonly shown: (s: SettingsInput) => Shown;
  /** What ↵ does, in one word: on the row and in the legend. */
  readonly verb: (s: SettingsInput) => string;
  readonly go: (s: SettingsInput) => readonly Command[];
  readonly more: (s: SettingsInput) => string;
};

/** A value you type in the row itself — a ceiling, a branch, a server of yours (task row 127; the owner, 2026-10-10: "it
 *  should show composer inside the modal and not take a user to briefy composer") — kept as the line that sets it. */
export type TypedRow = Named & {
  readonly kind: 'typed';
  readonly shown: (s: SettingsInput) => Shown;
  /** `$` before what you type, or nothing. */
  readonly unit: string;
  /** What the row may hold as you type, checked at each key: a ceiling is a few digits and a point. */
  readonly fits: (typed: string) => boolean;
  /** What you typed becomes: a setting, or the command line it runs — null while it is not a value yet. */
  readonly rule: (typed: string, s: SettingsInput) => SettingsKeep | null;
  /** What to type, said under the list while what you typed is not a value yet. */
  readonly wants: (s: SettingsInput) => string;
  /** What a blank entry keeps — the setting taken back, so the row reads its default again — or null where blank
   *  just closes the typing. */
  readonly blank?: (s: SettingsInput) => SettingsKeep | null;
  readonly more: (s: SettingsInput) => string;
  /** What ↵ does, in a word, where it is not `change`. */
  readonly verb?: string;
};

/** A fact about this machine: read, never changed here, and the line under it says where it is changed. */
export type FactRow = Named & { readonly kind: 'fact'; readonly shown: (s: SettingsInput) => Shown; readonly more: (s: SettingsInput) => string };

export type SettingRow = ChoiceRow | GoRow | TypedRow | FactRow;
export type Group = { readonly head: (s: SettingsInput) => string; readonly rows: readonly SettingRow[]; /** A line under the group that is never a row: the look tab's marks, drawn as the sidebar draws them. */ readonly preview?: 'marks' };
export type Tab = { readonly name: string; readonly groups: readonly Group[] };

// ── The two doors a change goes through ─────────────────────────────────────────────────────────────────────────
/** A choice the daemon keeps, answered quietly (`settings.set`): the command a typed line runs, or a setting. */
export const kept = (what: string | SettingsKeep): readonly Command[] => [{ type: 'call', method: 'settings.set', params: typeof what === 'string' ? { line: what } : what }];
/** A change to the settings the dialog keeps (`core/setting.ts`), for this project or every project. */
export const setting = (patch: SettingPatch, here = false): SettingsKeep => ({ setting: patch, here });
/** A row whose answer is to be read — a card, a link, a list: the dialog steps aside and the line runs in the
 *  conversation, where the answer lands and stays. */
export const typed = (line: string): readonly Command[] => [{ type: 'line', text: line }];

/** A ceiling as it is typed: digits and a point, a few of them — anything longer is not a ceiling anyone means. */
const AMOUNT = /^(?:\d+(?:\.\d*)?|\.\d*)?$/u;
const AMOUNT_CHARS = 7;
export const isAmount = (typed: string): boolean => typed.length <= AMOUNT_CHARS && AMOUNT.test(typed);
/** The setting a ceiling becomes, or null while it is nothing or nought. */
export const ceiling = (typed: string, keep: (n: number) => SettingsKeep): SettingsKeep | null => (Number(typed) > 0 ? keep(Number(typed)) : null);

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** A folder's own name: the last part of its path. */
export const folderName = (folder: string): string => folder.split('/').filter((part) => part !== '').at(-1) ?? folder;

/** `on` or `off` for a flag the view holds, and '' before the view has come. */
export const flag = (s: SettingsInput, read: (v: SettingsView) => boolean): string => (s.view === null ? '' : read(s.view) ? 'on' : 'off');

/** What a row shows while the daemon has not answered yet. */
const WAITING_MARK = '…';
export const WAITING: Shown = { text: WAITING_MARK, tone: 'quiet' };

export const ON_OFF: readonly Choice[] = [
  { word: 'on', label: 'on' },
  { word: 'off', label: 'off' },
];

/** Whether a row is on screen for what the rows read: every row while nothing is read yet. */
export const shown = (s?: SettingsInput) => (row: SettingRow): boolean => s === undefined || row.shows === undefined || row.shows(s);

/** Every row of a tab, in order — those not on screen too. */
export const rowsOf = (tab: Tab | undefined): readonly SettingRow[] => (tab === undefined ? [] : tab.groups.flatMap((g) => g.rows));

/** The third line under the list: Briefy's default where the row has one, when a change applies, and the key back to
 *  the default on a row set away from it. */
export const thirdLine = (row: SettingRow, s: SettingsInput): string => {
  const standard = row.kind === 'choice' && row.standard !== undefined ? row.choices.find((x) => x.word === row.standard)?.label : undefined;
  const applies = typeof row.applies === 'function' ? row.applies(s) : (row.applies ?? '');
  const parts = [standard === undefined ? '' : `Default: ${standard}`, applies, changed(row, s) ? 'r resets' : ''];
  return parts.filter((p) => p !== '').join(' · ');
};

/** What a row can be found by: its name, what it is for, its tab, and every choice it offers — `paper` finds the theme. */
const findable = (tab: Tab, row: SettingRow): string => [tab.name, row.name, row.help, ...(row.kind === 'choice' ? row.choices.map((c) => c.label) : [])].join(' ').toLowerCase();

/** Search (`/`): every row on every tab whose words hold what was typed, with the tab it lives on. Each word is
 *  looked for once and each row's words are put together once (row 41): a pasted search of forty thousand words put
 *  every row's together again for each of them, a quarter of a second a key. The last answer is kept: one key asks
 *  it from the walk, the draw and the legend, and a pasted query was split and searched again for each. */
type Found = readonly { readonly tab: Tab; readonly row: SettingRow }[];
let lastFound: { readonly tabs: readonly Tab[]; readonly query: string; readonly hits: Found } | null = null;
export const found = (tabs: readonly Tab[], query: string): Found => {
  if (lastFound?.tabs === tabs && lastFound.query === query) return lastFound.hits;
  const words = [...new Set(query.toLowerCase().split(/\s+/u).filter((w) => w !== ''))];
  const hits = tabs.flatMap((tab) =>
    rowsOf(tab)
      .filter((row) => {
        const text = findable(tab, row);
        return words.every((w) => text.includes(w));
      })
      .map((row) => ({ tab, row })),
  );
  lastFound = { tabs, query, hits };
  return hits;
};

type At = NonNullable<Ui['settings']>;

/** The rows the bar walks right now: the open tab's, or what the search found — those on screen for `s`. */
export const walkedRows = (tabs: readonly Tab[], at: At, s?: SettingsInput): readonly SettingRow[] => (at.search === null ? rowsOf(tabs[at.tab]) : found(tabs, at.search).map((f) => f.row)).filter(shown(s));

/** The row the bar is on, or null on an empty search. */
export const barRow = (tabs: readonly Tab[], at: At, s?: SettingsInput): SettingRow | null => walkedRows(tabs, at, s)[at.row] ?? null;

/** A row's value in words, for a screen reader: the choice in force and every one it could be, or the value and where
 *  it comes from — what the dialog says in colour and position, said in order instead. */
export const valueSaid = (row: SettingRow, s: SettingsInput): string => {
  if (row.kind !== 'choice') {
    const v = row.shown(s);
    // `…` is the dialog's own mark for a value on its way; said aloud it is a word.
    const text = v.text === WAITING_MARK ? 'not read yet' : v.text;
    return v.detail === undefined || v.detail === '' ? text : `${text}, ${v.detail}`;
  }
  const now = row.choices.find((x) => x.word === row.current(s))?.label ?? 'not read yet';
  const idle = row.idle?.(s) ?? '';
  return `${now}${idle === '' ? '' : `, ${idle}`}, one of ${row.choices.map((x) => x.label).join(', ')}`;
};

/** A door's state as a row says it: ● connected, ○ not. */
export const connected = (yes: { readonly on: boolean }, words: { readonly on: string; readonly off: string }): Shown => (yes.on ? { text: `● ${words.on}`, tone: 'good' } : { text: `○ ${words.off}`, tone: 'quiet' });
