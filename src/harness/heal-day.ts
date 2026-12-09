// **Four heals a day, then yours** (2026-11-24): every kind of red is filed by one door (`main-watch.ts fileHeal`), and
// nothing counted what it filed: 13 in one day. Counted off the heals' own rows, so a restart, an ending, a dismissal or
// other words take none off. It only ever files less: a red whose repair is there to reuse is answered as before.
import type { EventBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import type { Store } from '../memory/store.js';
import { isHealLine } from './heal-line.js';
import { repairComing } from './root-cause.js';

/** The most heals a repo files in any 24 hours, on every branch. */
const DAY_REPAIRS = 4;
const DAY_MS = 86_400_000;

/** Whether this repo filed its heals for the day, so this red's is not: each red is said once while the same heals fill the
 *  day — `what` is what failed, whichever tip it failed at. A store that cannot be read is the filing's own to say. */
export const dayIsFull = (d: { readonly cwd: string; readonly store: Store; readonly bus: EventBus }, red: { readonly said: string; readonly what: string }, signature: string): boolean => {
  const rows = d.store.tasks();
  if (!rows.ok) return false;
  const now = Date.now();
  const filed = rows.value.filter((r) => r.at > now - DAY_MS && isHealLine(r.brief));
  if (filed.length < DAY_REPAIRS || (signature !== '' && repairComing(d.store, signature))) return false;
  const newest = filed.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a)).id;
  const ref = `heal-day:${repoKey(d.cwd)}:${newest}:${red.what}`;
  const taken = d.store.takeRequest('', ref, red.said);
  if (taken.ok && !taken.value.inserted) return true;
  const say = (detail: string): void => { d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${red.said} — ${detail}` }); };
  say(`not healed: Briefy filed ${String(filed.length)} repairs in this repo in the last 24 hours (${filed.map((r) => `#${r.id}`).join(', ')}), the most it files in a day. This one needs you`);
  d.store.answerRequest('', ref, JSON.stringify(ok({ text: red.said })));
  return true;
};
