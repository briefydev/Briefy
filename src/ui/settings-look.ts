// The settings dialog's last two tabs (2026-10-01), split from `settings-rows.ts` at the 300-line rule: **look** — the
// theme and the marks, kept for every window, and the switches this window holds for itself — and **about**,
// the one tab that only reads: what is running, on what, inside what, and where to change what cannot be changed here.
import { newer } from '../core/update-check.js';
import { localDate } from '../core/time.js';
import { MARKS } from '../core/theme.js';
import { UI } from '../core/budgets.js';
import type { SettingsView } from '../core/rpc.js';
import { kept, ON_OFF, type ChoiceRow, type FactRow, type SettingsInput, type Shown, type Tab, WAITING } from './settings-model.js';
import { wayWord } from './new-form.js';
import { ageDue } from './paint/living.js';
import { stepNext } from './paint/units.js';

const everyWindow = (): string => 'every window';
const thisWindow = (): string => 'this window';
const onOff = (s: SettingsInput, read: (ui: SettingsInput['ui']) => boolean): string => (read(s.ui) ? 'on' : 'off');

const theme: ChoiceRow = {
  kind: 'choice',
  id: 'theme',
  name: 'theme',
  help: 'The colours every Briefy window paints in — it changes as you move.',
  choices: [
    { word: 'clay', label: 'clay · dark' },
    { word: 'paper', label: 'paper · light' },
  ],
  current: (s) => s.theme,
  choose: (word) => kept(`/theme ${word}`),
  means: (word) => (word === 'clay' ? 'clay: the dark room' : 'paper: the light page'),
};

const MARK_LABEL: Readonly<Record<string, string>> = { dots: '● dots', symbols: '◐ symbols' };
const marks: ChoiceRow = {
  kind: 'choice',
  id: 'marks',
  name: 'worker marks',
  help: 'How the sidebar and the board mark what each worker is doing.',
  choices: MARKS.map((m) => ({ word: m, label: MARK_LABEL[m] ?? m })),
  current: (s) => s.ui.marks,
  choose: (word) => kept(`/marks ${word}`),
  means: (word) => (word === 'dots' ? 'dots: one glyph, and its colour says the state' : 'symbols: a glyph per state, for a terminal whose colours you do not trust'),
};

/** The client's own switches: nothing crosses the socket, and each holds for this window until it closes. */
const motion: ChoiceRow = {
  kind: 'choice',
  id: 'motion',
  name: 'motion',
  help: 'The marks that move: the shimmer on a working row, the star, the flashes.',
  choices: ON_OFF,
  current: (s) => onOff(s, (ui) => ui.motion),
  choose: (word) => [{ type: 'patch', patch: { motion: word === 'on' } }],
  means: (word) => (word === 'on' ? 'on: things move; `BRIEFY_MOTION=off` at start keeps it off for good' : 'off: everything holds still'),
};

const turns: ChoiceRow = {
  kind: 'choice',
  id: 'details',
  name: 'worker detail',
  help: 'How much a worker pane shows (ctrl+o).',
  choices: [
    { word: 'one line', label: 'folded' },
    { word: 'open', label: 'all open' },
  ],
  current: (s) => (s.ui.details ? 'open' : 'one line'),
  choose: (word) => [{ type: 'patch', patch: { details: word === 'open' } }],
  means: (word) => (word === 'open' ? 'all open: every fold and cut open' : 'folded: looking is one line, long output cut'),
};

const mouse: ChoiceRow = {
  kind: 'choice',
  id: 'mouse',
  name: 'mouse',
  help: 'Clicks, the wheel and drags in Briefy. Off gives your terminal its own text selection back.',
  choices: ON_OFF,
  current: (s) => onOff(s, (ui) => ui.mouse),
  choose: (word) => [{ type: 'patch', patch: { mouse: word === 'on' } }],
  means: (word) => (word === 'on' ? 'on: ^F turns it off for a moment, to copy text' : 'off: your terminal selects text; ^F turns clicks back on'),
};

/** How far a notch of the wheel goes, and whether a long spin gathers pace (the owner, 2026-11-11): the two numbers
 *  `engine/wheel.ts` reads, each for this window. */
const WHEEL_MEANS: Readonly<Record<string, string>> = { '1': '1 row: slow and exact', '3': '3 rows: the desktop’s own step', '5': '5 rows: fast' };
const wheel: ChoiceRow = {
  kind: 'choice',
  id: 'wheel',
  name: 'wheel',
  help: 'How far one notch of the wheel moves what is under the pointer.',
  choices: [
    { word: '1', label: '1 row' },
    { word: '3', label: '3 rows' },
    { word: '5', label: '5 rows' },
  ],
  current: (s) => String(s.ui.wheelRows ?? UI.wheelLines),
  choose: (word) => [{ type: 'patch', patch: { wheelRows: Number(word) } }],
  means: (word) => WHEEL_MEANS[word] ?? word,
};

const boost: ChoiceRow = {
  kind: 'choice',
  id: 'boost',
  name: 'wheel boost',
  help: 'A long, fast spin of the wheel goes further with every notch.',
  choices: ON_OFF,
  current: (s) => onOff(s, (ui) => ui.wheelBoost !== false),
  choose: (word) => [{ type: 'patch', patch: { wheelBoost: word === 'on' } }],
  means: (word) => (word === 'on' ? 'on: keep spinning and each notch moves two, then three times as far' : 'off: every notch moves the same'),
};

export const lookTab: Tab = {
  name: 'look',
  groups: [
    { head: everyWindow, rows: [theme, marks], preview: 'marks' },
    { head: thisWindow, rows: [motion, turns, mouse, wheel, boost] },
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

const version = fact({ id: 'version', name: 'version', help: 'The Briefy running this window.', shown: (s) => (s.view === null ? WAITING : { text: s.view.about.version === '' ? 'from source' : s.view.about.version, tone: 'plain', detail: builtOn(s.view.about.build) }), more: () => '`briefy doctor` in a shell checks every part of it, one line each' });

/** A newer release than this copy, as the daemon's last check found it. */
const outNow = (a: SettingsView['about']): boolean => a.latest !== '' && a.version !== '' && newer(a.latest, a.version);

const updates = fact({
  id: 'updates',
  name: 'updates',
  help: 'Whether a newer Briefy is out: it is said once, when Briefy starts.',
  shown: (s) => {
    const a = s.view?.about;
    if (a === undefined) return WAITING;
    if (!a.checks) return { text: 'check off', tone: 'quiet' };
    // "Up to date" is a claim only a release to compare against may make. Not asked yet (a first start), or asked
    // and no release came back — offline, or none published — says which (`update-check.ts noticed` stamps both).
    if (a.checkedAt === 0) return { text: 'not checked yet', tone: 'quiet' };
    if (a.latest === '' || a.version === '') return { text: 'no release found', tone: 'quiet' };
    return outNow(a) ? { text: `${a.latest} is out`, tone: 'bad' } : { text: 'up to date', tone: 'good' };
  },
  more: (s) => {
    const a = s.view?.about;
    if (a?.checks === false) return 'the check is off; `"update": { "check": true }` in ~/.briefy/config.json turns it on';
    return a !== undefined && outNow(a) ? '`briefy doctor` in a shell says how this copy gets it' : 'the check turns off with `"update": { "check": false }` in ~/.briefy/config.json';
  },
});

const daemon = fact({ id: 'daemon', name: 'daemon', help: 'The background process that runs your tasks.', shown: (s) => (s.view === null ? WAITING : { text: '● answering', tone: 'good', detail: upFor(s.now - s.view.about.bootAt, s.now) }), more: () => 'it keeps running when this window closes; `briefy stop` stops it' });

/** Where models come from, counted: the picker's list, by the sign-in each rides. */
const SIGN_INS: readonly (readonly [string, string])[] = [
  ['plan', 'on your plan'],
  ['api', 'by api key'],
  ['local', 'on this machine'],
];
const signIns = fact({
  id: 'signins',
  // "sign-ins · 19 on your plan" read as nineteen sign-ins (task row 97): it counts the models, so it says models.
  name: 'models',
  help: 'The models you can pick, by where each comes from: a plan sign-in, an API key, or this machine.',
  shown: (s) => {
    const fronts = s.fronts?.fronts;
    if (fronts === undefined) return WAITING;
    const said = SIGN_INS.map(([quota, words]) => ({ n: fronts.filter((x) => x.quota === quota).length, words })).filter((x) => x.n !== 0).map((x) => `${String(x.n)} ${x.words}`);
    return said.length === 0 ? { text: 'none', tone: 'bad' } : { text: said.join(' · '), tone: 'plain' };
  },
  more: () => 'any one is enough; `briefy doctor` says how to sign in to more',
});

/** Each CLI you drive and where it stands on a login (sign in on the fly, 2026-10-05): information only — the `+` form
 *  signs one in, or asks your OK for it (task row 111), as it opens it, and a key is typed there. */
const drives = fact({
  id: 'drives',
  name: 'your CLIs',
  help: 'The CLIs you drive here, and whether each opens at once.',
  shown: (s) => {
    const clis = s.view?.drives;
    if (clis === undefined) return WAITING;
    if (clis.length === 0) return { text: 'none here', tone: 'quiet' };
    return { text: clis.map((c) => `${c.name} ${wayWord(c.login, c.plan)}`).join(' · '), tone: clis.every((c) => c.login === 'ready') ? 'good' : 'plain' };
  },
  more: () => '+ on one that is not ready runs its sign-in first — once, and every agent uses it after',
});

const JAIL_SAID: Readonly<Record<string, Shown>> = { off: { text: 'OFF — workers run unconfined', tone: 'bad' }, none: { text: 'none on this machine', tone: 'bad' } };
const sandbox = fact({ id: 'sandbox', name: 'sandbox', help: 'The jail every agent’s commands run inside, on this machine.', shown: (s) => (s.view === null ? WAITING : (JAIL_SAID[s.view.about.jail] ?? { text: `● ${s.view.about.jail}`, tone: 'good' })), more: () => 'a worker reaches its own worktree and nothing else of yours' });

const workers = fact({ id: 'workers', name: 'workers', help: 'How many tasks run at once across every project.', shown: (s) => (s.view === null ? WAITING : { text: `${String(s.view.limits.workers)} at once`, tone: 'plain', detail: `this machine holds ${String(s.view.limits.holds)}` }), more: () => '`"limits": { "workers": n }` in ~/.briefy/config.json sets it; a project’s own is on the work tab' });

const terminal = fact({ id: 'terminal', name: 'terminal', help: 'What this terminal can show.', shown: (s) => (s.terminal === undefined ? WAITING : { text: s.terminal, tone: 'plain' }), more: () => '`BRIEFY_NO_MOUSE=1` or `BRIEFY_MOTION=off` before starting Briefy turn the mouse or motion off for good' });

const home = fact({ id: 'home', name: 'home', help: 'Where Briefy keeps your settings, your tasks and its logs.', shown: (s) => (s.view === null ? WAITING : { text: s.view.about.home, tone: 'plain' }), more: () => 'config.json holds the settings, keys.json your own keys, briefy.sqlite the tasks and memory' });

export const aboutTab: Tab = {
  name: 'about',
  groups: [
    { head: () => 'briefy', rows: [version, updates, daemon] },
    { head: () => 'this machine', rows: [signIns, drives, sandbox, workers, terminal, home] },
  ],
};

