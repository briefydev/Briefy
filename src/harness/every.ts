// Work on a clock: `/every night <line>` — or `hour`, `day 06:30`, `monday 09:00`, `week` — files the line through the
// front's own door at that time, as if it were typed then: planned, reviewed, gated and merged like any line. A time the
// daemon slept through runs once when it wakes, never once per time missed. Kept in the config by folder, as the dial is.
import { heldConfig, readWhole, writeConfig, type Config } from '../core/config.js';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { insidePath, sameKey } from '../core/same-path.js';
import { everyLook, type Looks } from './looks.js';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export const MINUTES = 60;
const HOUR_MS = 3_600_000;
const WEEK_DAYS = 7;
const EVERY_MS = 60_000;
const NIGHT_HOUR = 2;
const MORNING_HOUR = 9;
const NIGHT = NIGHT_HOUR * MINUTES;
const MORNING = MORNING_HOUR * MINUTES;
/** Words a time takes: the word, and the clock after it. */
const WITH_CLOCK = 2;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/u;

/** A time of day in minutes, or the hour. */
export type When = { readonly kind: 'hour' } | { readonly kind: 'day'; readonly at: number } | { readonly kind: 'weekday'; readonly day: number; readonly at: number };

const clockOf = (word: string | undefined): number | null => {
  const m = CLOCK.exec(word ?? '');
  return m === null ? null : Number(m[1]) * MINUTES + Number(m[2]);
};

/** `hour` · `night` · `week` · `day [HH:MM]` · `<weekday> [HH:MM]`: the words read as a time, and how many it took. */
export const whenOf = (words: readonly string[]): { readonly when: When; readonly used: number } | null => {
  const [first = '', second] = words.map((w) => w.toLowerCase());
  if (first === 'hour') return { when: { kind: 'hour' }, used: 1 };
  if (first === 'night') return { when: { kind: 'day', at: NIGHT }, used: 1 };
  if (first === 'week') return { when: { kind: 'weekday', day: 1, at: MORNING }, used: 1 };
  const at = clockOf(second);
  const used = at === null ? 1 : WITH_CLOCK;
  if (first === 'day') return { when: { kind: 'day', at: at ?? MORNING }, used };
  const day = DAYS.findIndex((d) => d === first);
  return day < 0 ? null : { when: { kind: 'weekday', day, at: at ?? MORNING }, used };
};

/** The latest time it was due, at or before `now`, on this machine's clock. */
export const lastDue = (when: When, now: number): number => {
  const d = new Date(now);
  if (when.kind === 'hour') return d.setMinutes(0, 0, 0);
  d.setHours(Math.floor(when.at / MINUTES), when.at % MINUTES, 0, 0);
  const back = when.kind === 'weekday' ? (d.getDay() - when.day + WEEK_DAYS) % WEEK_DAYS : 0;
  d.setDate(d.getDate() - back);
  if (d.getTime() > now) d.setDate(d.getDate() - (when.kind === 'weekday' ? WEEK_DAYS : 1));
  return d.getTime();
};

const nextAfter = (when: When, now: number): number => {
  const last = new Date(lastDue(when, now));
  if (when.kind === 'hour') return last.getTime() + HOUR_MS;
  last.setDate(last.getDate() + (when.kind === 'weekday' ? WEEK_DAYS : 1));
  return last.getTime();
};

export const schedulePreview = (text: string, now = Date.now()): { readonly valid: boolean; readonly text: string } => {
  const words = text.trim().split(/\s+/u);
  const parsed = whenOf(words);
  if (parsed?.used !== words.length) return { valid: false, text: 'Choose hour, night, week, day HH:MM, or a weekday and HH:MM.' };
  return { valid: true, text: `Time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}. First run: ${new Date(nextAfter(parsed.when, now)).toLocaleString()}.` };
};

type Kept = Config['schedules'][number];

/** Whether a folder has left the sidebar, or the one it is inside has (`repos.ts archived`): nothing of it runs by itself
 *  until it is back. */
const leftOut = (c: Pick<Config, 'archived'>, folder: string): boolean => c.archived.some((a) => sameKey(a, folder) || insidePath(folder, a));

/** Whether a config has the lines, and the folders out of the sidebar, as the file has them. */
const whole = (c: Config): boolean => readWhole(c, 'schedules', 'archived');
/** The last config read that was: a torn or broken read is no news, never "no lines". */
let good: Config | null = null;

/** **The lines on a clock as the file has them now** — one folder's, or every folder's — and those of them that run.
 *  The one reading for the clock, the holds and the wake: the daemon's own copy of the config was made at its boot and
 *  never saw a line set or taken off since (2026-11-24), so a folder let go was not woken for one. Null where the file
 *  was never read whole: nothing is known of them yet. */
export const schedulesKept = async (folder?: string): Promise<{ readonly all: readonly Kept[]; readonly running: readonly Kept[] } | null> => {
  const read = await heldConfig(paths.config);
  if (whole(read)) good = read;
  const config = good;
  if (config === null) return null;
  const all = config.schedules.filter((s) => folder === undefined || sameKey(s.folder, folder));
  return { all, running: all.filter((s) => !leftOut(config, s.folder)) };
};

/** A folder's lines, then those an earlier build kept under the subfolder it was opened in. */
const mine = async (folder: string, cwd: string): Promise<readonly Kept[]> => {
  const here = (await schedulesKept(folder))?.all ?? [];
  return sameKey(cwd, folder) ? here : [...here, ...((await schedulesKept(cwd))?.all ?? [])];
};

const sameLine = (a: Kept, b: Kept): boolean => a.folder === b.folder && a.when === b.when && a.line === b.line;

/** How many of `kept` run within `ms` of `now`: due and not run yet, or due again by then. Work yet to run, which
 *  keeps an idle daemon up (`idle.ts`); one further off runs once when its folder is next opened. */
export const dueWithin = (kept: readonly Kept[], ms: number, now: number): number =>
  kept.filter((s) => {
    const when = whenOf(s.when.split(' '))?.when;
    return when !== undefined && (lastDue(when, now) > s.last || nextAfter(when, now) <= now + ms);
  }).length;

const USAGE ='usage: /every night|hour|week|day [HH:MM]|<weekday> [HH:MM] <what to do> · /every lists · /every off <n>';

const LEFT = ' — this folder is out of the sidebar: nothing runs here until it is back';
/** What a folder out of the sidebar adds to its answer: its lines wait, and nobody would know why. */
const waits = async (folder: string): Promise<string> => (leftOut(await heldConfig(paths.config), folder) ? LEFT : '');

const listed = async (folder: string, here: readonly Kept[]): Promise<string> =>
  (here.length === 0 ? `nothing here runs on a clock — ${USAGE}` : `${here.map((s, i) => `${String(i + 1)}. every ${s.when}: ${s.line}`).join('\n')}${await waits(folder)}`);

const takenOff = async (here: readonly Kept[], n: string): Promise<string> => {
  const gone = here[Number(n) - 1];
  if (gone === undefined) return `there is no ${n} — /every lists them`;
  const found = { at: -1 };
  const saved = await writeConfig(paths.config, ({ schedules }) => {
    found.at = schedules.findIndex((s) => sameLine(s, gone));
    return found.at < 0 ? null : { schedules: schedules.filter((_, i) => i !== found.at) };
  });
  if (saved.ok && found.at < 0) return `there is no ${n} — /every lists them`;
  return saved.ok ? `off: every ${gone.when}: ${gone.line}` : saved.error;
};

type Asking = { /** The card a new line is set on. */ readonly ask: (text: string, options: readonly string[]) => Promise<string>; readonly now?: number; /** Where the folder was opened, a subfolder of it perhaps. */ readonly cwd?: string };
const ADD = 'schedule', CANCEL = 'cancel';

/** A new line is set only by a yes on its card: it spends each time it runs, with nobody there. */
const setOn = async (ask: Asking['ask'], s: Kept, first: number): Promise<string> => {
  const at = new Date(first).toLocaleString();
  if ((await ask(`Run “${s.line}” every ${s.when}, as if you typed it each time, first at ${at}? Each run spends usage, until /every off. It runs while Briefy runs; a time it misses runs once, when Briefy next runs here.`, [ADD, CANCEL])) !== ADD) return 'nothing was scheduled';
  const saved = await writeConfig(paths.config, ({ schedules }) => ({ schedules: [...schedules, s] }));
  return saved.ok ? `every ${s.when}: “${s.line}” — filed then as if you typed it, first at ${at}${await waits(s.folder)}` : saved.error;
};

/** `/every …`: set one, list them, or take one off. A new one first runs at its next time, never at once. */
export const scheduleCommand = async (folder: string, rest: readonly string[], d: Asking): Promise<string> => {
  const now = d.now ?? Date.now(), kept = await mine(folder, d.cwd ?? folder);
  if (rest.length === 0) return listed(folder, kept);
  if (rest[0] === 'off') return takenOff(kept, rest[1] ?? '');
  const read = whenOf(rest);
  const line = rest.slice(read?.used ?? 0).join(' ').trim();
  if (read === null || line === '') return USAGE;
  return setOn(d.ask, { folder, when: rest.slice(0, read.used).join(' '), line, last: now }, nextAfter(read.when, now));
};

const dueNow = (s: Kept, now: number): boolean => {
  const when = whenOf(s.when.split(' '))?.when;
  return when !== undefined && lastDue(when, now) > s.last;
};

/** **A due line's run taken, in one write**: kept as run before it is filed, so a look that overlaps this one, or a
 *  restart mid-file, never files it twice. A line taken off since the look read it, run since, or whose folder left the
 *  sidebar is not this look's to run; nor is one of a file that does not read whole, nor one whose run could not be kept,
 *  which every look after would file again. */
const taken = async (s: Kept, now: number): Promise<boolean> => {
  const run = { due: false };
  const saved = await writeConfig(paths.config, (c) => {
    run.due = whole(c) && !leftOut(c, s.folder) && c.schedules.some((x) => sameLine(x, s) && dueNow(x, now));
    return run.due ? { schedules: c.schedules.map((x) => (sameLine(x, s) ? { ...x, last: now } : x)) } : null;
  });
  if (!saved.ok) log(`${s.folder}: every ${s.when} was not run — its time could not be kept: ${saved.error}`);
  return run.due && saved.ok;
};

/** The clock: each line whose time came since it last ran, filed through the front's door once, its time kept. */
export const runSchedules = (d: { readonly folder: string; readonly cwd?: string; readonly file: () => ((line: string) => Promise<string>) | null; readonly now?: () => number; readonly everyMs?: number }): Looks =>
  everyLook(async (away) => {
    const file = d.file();
    if (file === null) return;
    const now = (d.now ?? Date.now)();
    for (const s of await away(mine(d.folder, d.cwd ?? d.folder))) {
      if (dueNow(s, now) && (await away(taken(s, now)))) await away(file(s.line));
    }
  }, d.everyMs ?? EVERY_MS, 'schedules');
