// A newer Briefy, the way an app shows it (the owner, 2026-12-11: "like Ghostty, in the bottom right"). The daemon asks
// the release page for the latest tag once a day (`dueForCheck`); an install brings itself to it in the background and
// restarts at its next safe point, as agent CLIs do. What the person sees is **one pill** at the
// status line's right end (`ui/screens/cockpit-bar.ts`): a release out, one downloading, one installed and waiting for
// the restart, the version it updated to, or an update that failed. A press on it runs `/update`, which checks now and
// says where it stands. Everything here is pure: the state is the config's `update` block and the caller's clock.
import { z } from 'zod';
import type { Config } from './config.js';

export type UpdateState = Config['update'];

/** How long a check's answer is kept before the release page is asked again. */
export const CHECK_EVERY_MS = 86_400_000;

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

/** A check's answer folded in: the latest known — never moved back by an older answer — and the clock stamped. */
export const noticed = (s: UpdateState, latest: string, now: number): UpdateState => (latest !== '' && newer(latest, s.latest) ? { ...s, latest, checkedAt: now } : { ...s, checkedAt: now });

/** The pill: `out` a release this copy does not take by itself (`how` says how it updates), `getting` one downloading (`how`: how much
 *  has come, '42%'),
 *  `restart` one installed and waiting for the daemon's safe point, `updated` the version this daemon came up on, and
 *  `failed` an update that did not install (`how` says why). `agents`: nothing of Briefy's own, but an agent CLI's update
 *  or a new model, counted in `version` (`providers/cli-news.ts`). The daemon's word, on `status` and `update.changed`. */
export const updateShown = z.object({ kind: z.enum(['out', 'getting', 'restart', 'updated', 'failed', 'agents']), version: z.string(), how: z.string().default('') });
export type UpdateShown = z.infer<typeof updateShown>;

/** The release out that this copy has not taken, or null: the check on, and the latest newer than what runs. */
export const outOf = (s: UpdateState, current: string | null, how: string): UpdateShown | null =>
  current === null || !s.check || s.latest === '' || !newer(s.latest, current) ? null : { kind: 'out', version: s.latest, how };

/** Where a release's notes are: GitHub's page for its tag. */
export const notesOf = (version: string): string => `https://github.com/briefydev/Briefy/releases/tag/v${version}`;

/** The pill's words, short enough for the status line. */
export const pillWords = (u: UpdateShown): string =>
  ({ out: `${u.version} available`, getting: `Updating to ${u.version}${u.how === '' ? '' : ` · ${u.how}`}`, restart: `${u.version} ready`, updated: `Updated to ${u.version}`, failed: 'Update failed', agents: u.version })[u.kind];
