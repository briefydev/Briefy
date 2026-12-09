// A newer Briefy, said once and never nagged (T30 row 3). The daemon asks the release page once a day for the
// latest tag; when it is newer than this copy, the next attach greets with one line — `briefy 0.2.0 is out ·
// <how this copy upgrades>` (`harness/install.ts upgradeWith`) — and the line is then snoozed: a day, then two, then a week, a rung further each time it
// is shown; a newer release than the one snoozed starts the ladder over. After an upgrade the first attach says
// `updated to 0.2.0`, once. Everything here is pure: the state is the config's `update` block, the clock
// and the fetch are the caller's, and `update.check = false` turns the whole thing off.
import type { Config } from './config.js';

export type UpdateState = Config['update'];

const DAY_MS = 86_400_000;
const TWO_DAYS = 2;
const A_WEEK = 7;
/** The snooze ladder: shown, the line sleeps a day; shown again, two; then a week, and a week every time after. */
export const LADDER_MS: readonly number[] = [DAY_MS, TWO_DAYS * DAY_MS, A_WEEK * DAY_MS];
/** How long a check's answer is kept before the release page is asked again. */
export const CHECK_EVERY_MS = DAY_MS;

const parts = (v: string): readonly number[] => v.replace(/^v/u, '').split('.').map((p) => Number.parseInt(p, 10) || 0);
/** Whether `a` is a newer version than `b`: numbers by dot, the way semver reads them; a tag's `v` is dropped. */
export const newer = (a: string, b: string): boolean => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
};

/** Whether the release page is due a look: the check on, and never looked or a day since the last. */
export const dueForCheck = (s: UpdateState, now: number): boolean => s.check && (s.checkedAt === 0 || now - s.checkedAt >= CHECK_EVERY_MS);

/** A check's answer folded in: the latest known, the clock stamped; a release newer than the one snoozed starts
 *  the ladder over, so a person who snoozed 0.2.0 for a week hears of 0.3.0 the next morning. */
export const noticed = (s: UpdateState, latest: string, now: number): UpdateState =>
  latest !== '' && newer(latest, s.latest) ? { ...s, latest, checkedAt: now, snoozedUntil: 0, snoozes: 0 } : { ...s, checkedAt: now };

/** The line to say at this attach — the newer release, and `upgrade`, how this copy becomes it — and the state after
 *  saying it. Nothing to say while the latest is not newer than this copy, or the line is snoozed; said, it sleeps
 *  a rung further. */
export const updateLine = (s: UpdateState, current: string, now: number, upgrade: string): { readonly line: string; readonly next: UpdateState } => {
  if (!s.check || s.latest === '' || !newer(s.latest, current) || now < s.snoozedUntil) return { line: '', next: s };
  const rung = LADDER_MS[Math.min(s.snoozes, LADDER_MS.length - 1)] ?? DAY_MS;
  return { line: `briefy ${s.latest} is out · ${upgrade}`, next: { ...s, snoozedUntil: now + rung, snoozes: s.snoozes + 1 } };
};

/** `updated to <new>`, once: the version that ran last is remembered, and a newer one now says so. */
export const upgradedLine = (s: UpdateState, current: string): { readonly line: string; readonly next: UpdateState } => {
  if (s.ran === current) return { line: '', next: s };
  return { line: s.ran === '' || !newer(current, s.ran) ? '' : `updated to ${current}`, next: { ...s, ran: current } };
};

/** What an attach greets with (T30): the upgrade first, then the newer release — or nothing; and the state after. */
export const greeting = (s: UpdateState, current: string, now: number, upgrade: string): { readonly line: string; readonly next: UpdateState } => {
  const up = upgradedLine(s, current);
  const out = updateLine(up.next, current, now, upgrade);
  return { line: [up.line, out.line].filter((l) => l !== '').join(' · '), next: out.next };
};
