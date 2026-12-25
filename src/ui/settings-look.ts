// The settings dialog's last two tabs (2026-10-01), split from `settings-rows.ts` at the 300-line rule: **look** — the
// theme and the marks, kept for every window, and the switches this window holds for itself — and **about**,
// the one tab that only reads: what is running, on what, inside what, and where to change what cannot be changed here.
import { newer } from '../core/update-check.js';
import { localDate } from '../core/time.js';
import { DEFAULT_MARKS, DEFAULT_THEME, MARKS } from '../core/theme.js';
import { UI } from '../core/budgets.js';
import type { SettingsView } from '../core/rpc.js';
import { kept, ON_OFF, type ChoiceRow, type FactRow, type SettingsInput, type Shown, type Tab, WAITING } from './settings-model.js';
import { wayWord } from './new-form.js';
import { ageDue } from './paint/living.js';
import { stepNext } from './paint/units.js';

const everyWindow = (): string => 'All windows';
const thisWindow = (): string => 'This window';
const onOff = (s: SettingsInput, read: (ui: SettingsInput['ui']) => boolean): string => (read(s.ui) ? 'on' : 'off');
const AT_ONCE = 'applies at once';

const theme: ChoiceRow = {
  kind: 'choice',
  id: 'theme',
  name: 'Theme',
  standard: DEFAULT_THEME,
  help: 'The colours of every Briefy window, previewed as you move.',
  applies: AT_ONCE,
  choices: [
    { word: 'clay', label: 'clay · dark' },
    { word: 'paper', label: 'paper · light' },
  ],
  current: (s) => s.theme,
  choose: (word) => kept(`/theme ${word}`),
  means: (word) => (word === 'clay' ? 'clay · dark: a dark background' : 'paper · light: a light background'),
};

const MARK_LABEL: Readonly<Record<string, string>> = { dots: '● dots', symbols: '◐ symbols' };
const marks: ChoiceRow = {
  kind: 'choice',
  id: 'marks',
  name: 'Worker marks',
  standard: DEFAULT_MARKS,
  help: 'How the sidebar and board show what each worker is doing.',
  applies: AT_ONCE,
  choices: MARKS.map((m) => ({ word: m, label: MARK_LABEL[m] ?? m })),
  current: (s) => s.ui.marks,
  choose: (word) => kept(`/marks ${word}`),
  means: (word) => (word === 'dots' ? '● dots: one dot per worker; its colour shows the state' : '◐ symbols: a different symbol per state, clear without colour'),
};

/** The client's own switches: nothing crosses the socket, and each holds for this window until it closes — across a
 *  move to another project and a reconnect (`engine/move.ts`). */
const motion: ChoiceRow = {
  kind: 'choice',
  id: 'motion',
  name: 'Animations',
  standard: 'on',
  help: 'Moving marks in this window.',
  applies: AT_ONCE,
  choices: ON_OFF,
  // Held off by the environment, it is off whatever the switch says, and says why (the coding CLIs' "Reduce motion").
  held: (s) => s.still ?? '',
  current: (s) => ((s.still ?? '') !== '' ? 'off' : onOff(s, (ui) => ui.motion)),
  choose: (word) => [{ type: 'patch', patch: { motion: word === 'on' } }],
  means: (word, s) => ((s.still ?? '') !== '' ? `off: ${s.still ?? ''}` : word === 'on' ? 'on: the shimmer on working rows, the star and the flashes' : 'off: everything stays still'),
};

const turns: ChoiceRow = {
  kind: 'choice',
  id: 'details',
  name: 'Worker detail',
  standard: 'one line',
  help: 'How much a worker pane shows. Ctrl+O switches it.',
  applies: AT_ONCE,
  choices: [
    { word: 'one line', label: 'folded' },
    { word: 'open', label: 'all open' },
  ],
  current: (s) => (s.ui.details ? 'open' : 'one line'),
  choose: (word) => [{ type: 'patch', patch: { details: word === 'open' } }],
  means: (word) => (word === 'open' ? 'all open: every step and all output shown' : 'folded: reading steps fold into one line, long output is cut'),
};

const mouse: ChoiceRow = {
  kind: 'choice',
  id: 'mouse',
  name: 'Mouse',
  standard: 'on',
  help: 'Clicks, wheel and drags. Off gives text selection to your terminal.',
  applies: 'off where the terminal has no mouse',
  choices: ON_OFF,
  current: (s) => onOff(s, (ui) => ui.mouse),
  choose: (word) => [{ type: 'patch', patch: { mouse: word === 'on' } }],
  means: (word) => (word === 'on' ? 'on: Ctrl+F switches it off and on again, to copy text' : 'off: select and copy with your terminal'),
};

/** How far a notch of the wheel goes (the owner, 2026-11-11): the number `engine/wheel.ts` reads, for this window. */
const WHEEL_MEANS: Readonly<Record<string, string>> = { '1': '1 row: one notch, one row', '3': '3 rows: the usual desktop step', '5': '5 rows: one notch, five rows' };
const wheel: ChoiceRow = {
  kind: 'choice',
  id: 'wheel',
  name: 'Scroll step',
  standard: String(UI.wheelLines),
  help: 'How far one notch of the mouse wheel scrolls. Trackpads move 1 row.',
  applies: AT_ONCE,
  choices: [
    { word: '1', label: '1 row' },
    { word: '3', label: '3 rows' },
    { word: '5', label: '5 rows' },
  ],
  current: (s) => String(s.ui.wheelRows ?? UI.wheelLines),
  choose: (word) => [{ type: 'patch', patch: { wheelRows: Number(word) } }],
  means: (word) => WHEEL_MEANS[word] ?? word,
};

export const lookTab: Tab = {
  name: 'Look',
  groups: [
    { head: everyWindow, rows: [theme, marks], preview: 'marks' },
    { head: thisWindow, rows: [motion, turns, mouse, wheel] },
  ],
};

// ── about ─────────────────────────────────────────────────────────────────────────────────────────────────────
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

/** `up 3h 12m`, `up 4m`: how long the daemon has been answering, `ms` at `now` — and the frame of its next minute
 *  asked for (task 496). */
const upFor = (ms: number, now: number): string => {
  ageDue(now + stepNext(ms, MS_PER_MINUTE));
  const minutes = Math.max(0, Math.floor(ms / MS_PER_MINUTE));
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  return hours === 0 ? `up ${String(minutes)}m` : `up ${String(hours)}h ${String(minutes % MINUTES_PER_HOUR)}m`;
};

const fact = (row: Omit<FactRow, 'kind'>): FactRow => ({ kind: 'fact', ...row });

/** The build stamp as a day. A compiled binary stamps the second it was built; a checkout, the millisecond its newest
 *  source file changed (`harness/install.ts buildStamp`) — a number either way, and no one reads a number as a date. */
const STAMP_IN_MS = 1e12;
const MS_PER_SECOND = 1000;
const builtOn = (stamp: string): string => {
  const n = Number(stamp);
  if (stamp === '' || !Number.isFinite(n) || n <= 0) return stamp;
  const day = localDate(n > STAMP_IN_MS ? n : n * MS_PER_SECOND);
  return n > STAMP_IN_MS ? `source, changed ${day}` : `built ${day}`;
};

const version = fact({ id: 'version', name: 'Version', help: 'The version of Briefy’s background service, which this window uses.', shown: (s) => (s.view === null ? WAITING : { text: s.view.about.version === '' ? 'from source' : s.view.about.version, tone: 'plain', detail: builtOn(s.view.about.build) }), more: () => '/update checks for a newer one' });

/** A newer release than this copy, as the daemon's last check found it. */
const outNow = (a: SettingsView['about']): boolean => a.latest !== '' && a.version !== '' && newer(a.latest, a.version);

/** **One row for what a new version does** (2026-12-12, Amp's auto / warn / disabled): the check and the install were
 *  a fact and two config keys on no screen. `/update <word>` keeps them through the daemon's live config. */
const UPDATE_MEANS: Readonly<Record<string, string>> = { automatic: 'automatic: installs it, restarts once agents are between turns', notify: 'notify only: shows a notice · /update installs it', off: 'off: never checks · /update still checks when you ask' };
const updatesNow = (a: SettingsView['about'] | undefined): string => (a === undefined ? '' : !a.checks ? 'off' : a.auto ? 'automatic' : 'notify');
/** Where the last check stands, after the default: "up to date" only once a release answered (`update-check.ts noticed`). */
const checked = (a: SettingsView['about'] | undefined): string => {
  if (a?.checks !== true) return '';
  if (a.checkedAt === 0) return 'not checked yet';
  if (a.latest === '' || a.version === '') return 'no release found';
  return outNow(a) ? `${a.latest} is out` : 'up to date';
};
const updates: ChoiceRow = {
  kind: 'choice',
  id: 'updates',
  name: 'Updates',
  standard: 'automatic',
  help: 'What Briefy does when a new version is out.',
  applies: (s) => checked(s.view?.about),
  details: 'A copy installed from git or npm only notifies: it updates the way it was installed.',
  choices: [
    { word: 'automatic', label: 'automatic' },
    { word: 'notify', label: 'notify only' },
    { word: 'off', label: 'off' },
  ],
  current: (s) => updatesNow(s.view?.about),
  choose: (word) => kept(`/update ${word}`),
  means: (word) => UPDATE_MEANS[word] ?? word,
};

const daemon = fact({ id: 'daemon', name: 'Background service', help: 'The background process that runs your tasks.', shown: (s) => (s.view === null ? WAITING : { text: '● answering', tone: 'good', detail: upFor(s.now - s.view.about.bootAt, s.now) }), more: () => 'It keeps running after this window closes · briefy stop ends it' });

/** Each CLI you drive and where it stands on a login (sign in on the fly, 2026-10-05): information only — the `+` form
 *  signs one in, or asks your OK for it (task row 111), as it opens it, and a key is typed there. */
const drives = fact({
  id: 'drives',
  name: 'Your CLIs',
  help: 'The coding CLIs you can open here, and whether each is ready.',
  shown: (s) => {
    const clis = s.view?.drives;
    if (clis === undefined) return WAITING;
    if (clis.length === 0) return { text: 'none here', tone: 'quiet' };
    return { text: clis.map((c) => `${c.name} ${wayWord(c.login, c.plan)}`).join(' · '), tone: clis.every((c) => c.login === 'ready') ? 'good' : 'plain' };
  },
  more: () => 'Opening one that is not ready runs its sign-in first',
});

/** The sandbox by what it does, not its program's name; off says so, and how it came to be off. */
const JAIL_SAID: Readonly<Record<string, Shown>> = { off: { text: '○ off · BRIEFY_JAIL=off was set when Briefy started', tone: 'bad' }, none: { text: '○ none · this machine has no sandbox Briefy can use', tone: 'bad' } };
const JAIL_NAME: Readonly<Record<string, string>> = { seatbelt: 'macOS sandbox', bwrap: 'bubblewrap' };
const sandbox = fact({
  id: 'sandbox',
  name: 'Sandbox',
  help: 'Confines work that did not begin with you, and yours if you say so.',
  shown: (s) => (s.view === null ? WAITING : (JAIL_SAID[s.view.about.jail] ?? { text: `● on · ${JAIL_NAME[s.view.about.jail] ?? s.view.about.jail}`, tone: 'good' })),
  more: (s) => (s.view !== null && JAIL_SAID[s.view.about.jail] !== undefined ? 'Workers’ commands can reach everything your account can' : 'Other work: its own copy, nothing else of yours · yours: see Work tab'),
});

/** The data folder, and what in it Briefy could not read: a value skipped in config.json is said here, never silently. */
const home = fact({
  id: 'home',
  name: 'Data folder',
  help: 'Where Briefy keeps settings, tasks and logs.',
  applies: (s) => ((s.view?.about.skipped ?? []).length === 0 ? 'Site sign-ins and pasted keys are stored encrypted in briefy.sqlite' : `config.json: ${(s.view?.about.skipped ?? []).join(', ')} could not be read · defaults used, the rest is in effect`),
  shown: (s) => (s.view === null ? WAITING : { text: s.view.about.home, tone: s.view.about.skipped.length === 0 ? 'plain' : 'bad' }),
  more: () => 'config.json: settings · keys.json: key bindings · briefy.sqlite: tasks',
});

export const aboutTab: Tab = {
  name: 'About',
  groups: [
    { head: () => 'Briefy', rows: [version, updates, daemon] },
    { head: () => 'This machine', rows: [drives, sandbox, home] },
  ],
};

