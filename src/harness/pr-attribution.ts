// Main's repair keeps its own branch and owner. A PR waits for it without starting a second code fix, until that repair's
// own PR has merged into the base this one waits on: GitHub runs nothing again because a base moved, so the red is then
// this PR's to repair, by the road any red check takes. A repair that ended any other way is said once, and the wait stands.
import type { PrRow, Store, TaskRow } from '../memory/store.js';
import { isHealLine } from './heal-line.js';
import { healerOf } from './main-watch.js';
import { mergedAs } from './pr-merge-landed.js';
import { sayPr } from './pr-open.js';
import { git } from './results.js';
import type { PrCheck } from './pr-read.js';
import { attributionOf, incidentsOf, markOf } from './root-cause.js';
import type { EventBus } from '../core/events.js';
import { fileFix, type PrFixDeps } from './pr-fix.js';

type Deps = { readonly store: Store; readonly bus: EventBus; readonly cwd: string };

const ENDED: ReadonlySet<string> = new Set(['failed', 'dropped']);
const CAUSE = /^root-cause:[0-9a-f]+$/u;

type Heal = { readonly id: string; readonly state: string; readonly pr: PrRow | null };
/** Main's repairs of one cause, newest last, each with its own PR; a PR that could not be read is as one still coming. */
const healsOf = (store: Store, tasks: readonly TaskRow[], cause: string): readonly Heal[] =>
  tasks.filter((t) => isHealLine(t.brief) && t.brief.includes(cause)).flatMap((t) => {
    const pr = store.prOf(t.id);
    return pr.ok ? [{ id: t.id, state: t.state, pr: pr.value }] : [];
  });

/** How a repair ended without reaching this PR's base, or null while it may still be on its way there. */
const endedOff = (heal: Heal, base: string): string | null => {
  if (ENDED.has(heal.state)) return heal.state;
  if (heal.pr === null) return heal.state === 'done' || heal.state === 'merged' ? `is ${heal.state} with no pull request` : null;
  if (heal.pr.state === 'closed') return 'had its pull request closed';
  return heal.pr.state === 'merged' && heal.pr.base !== base ? `merged into ${heal.pr.base === '' ? 'a branch not recorded' : heal.pr.base}` : null;
};

/** The repair's own merge into this base, in the base as last fetched here. */
const inBase = async (cwd: string, heal: Heal, base: string): Promise<boolean> => {
  const sha = heal.pr === null || base === '' || heal.pr.base !== base ? null : mergedAs(heal.pr);
  return sha !== null && (await git(cwd, ['merge-base', '--is-ancestor', sha, `origin/${base}`])).ok;
};

type Waits = { /** The merged repair that ended the wait, '' while none has. */ readonly over: string; /** How the newest repair ended short of this base. */ readonly off: string };
/** What became of each wait recorded on this head, by its mark: read off the rows and git, so a restart reads the same. */
const waitsOf = async (d: Deps, pr: PrRow, tasks: readonly TaskRow[]): Promise<ReadonlyMap<string, Waits>> => {
  const waits = new Map<string, Waits>(), head = `${pr.pushed}:base:`;
  for (const mark of pr.seen) {
    const cause = mark.startsWith(head) ? mark.slice(head.length) : '';
    if (!CAUSE.test(cause)) continue;
    const heals = healsOf(d.store, tasks, cause);
    let over = '';
    for (const heal of heals) if (await inBase(d.cwd, heal, pr.base)) over = `main repair #${heal.id} merged`;
    const last = heals.at(-1), off = last === undefined ? null : endedOff(last, pr.base);
    waits.set(mark, { over, off: off === null ? '' : `main repair #${last?.id ?? ''} ${off}` });
  }
  return waits;
};

/** Receipts apply only to the observed PR head: an old run stays main's until its repair has merged.
 *  Keep each remaining incident's own evidence, so another cause in the same job still gets repaired. */
export const attributePrFailures = async (d: Deps, pr: PrRow, checks: readonly PrCheck[]): Promise<{ readonly pr: PrRow; readonly checks: readonly PrCheck[] }> => {
  const tasks = d.store.tasks();
  if (!tasks.ok) {
    sayPr(d, pr.workId, `PR #${String(pr.number)}: could not look for main repairs — ${tasks.error.message}`);
    return { pr, checks: checks.map((check) => check.state === 'fail' ? { ...check, state: 'pending' } : check) };
  }
  const waits = await waitsOf(d, pr, tasks.value);
  let current = pr;
  const keep = (mark: string, line: string): void => {
    const seen = [...current.seen, mark];
    const saved = d.store.keepPr(pr.workId, { seen });
    if (saved.ok) {
      current = { ...current, seen };
      sayPr(d, pr.workId, `PR #${String(pr.number)}: ${line} · ${pr.url}`);
    } else {
      sayPr(d, pr.workId, `PR #${String(pr.number)}: could not keep main repair attribution — ${saved.error.message}`);
    }
  };
  /** The merged repair that ended this wait, '' while it stands; a repair that ended any other way is said once. */
  const overNow = (name: string, mark: string): string => {
    const { over = '', off = '' } = waits.get(mark) ?? {};
    if (over === '' && off !== '' && !current.seen.includes(`${mark}:${off}`)) keep(`${mark}:${off}`, `${name}: ${off} — still waiting for ${pr.base} to be repaired`);
    return over;
  };
  const attributed = checks.map((check): PrCheck => {
    if (check.state !== 'fail') return check;
    const tail = check.failure?.tail ?? check.tail ?? '';
    const incidents = incidentsOf(tail);
    const over = new Set<string>();
    const remaining = incidents.filter((incident) => {
      const mark = `${pr.pushed}:base:${markOf(incident.signature)}`;
      const recorded = current.seen.includes(mark);
      const repair = incident.files.map((file) => healerOf({ tasks: () => tasks }, file, incident.evidence)).find((id) => id !== null);
      const decision = attributionOf({ message: incident.evidence, incident: incident.signature, ...(repair === undefined && !recorded ? {} : { mainRepair: repair ?? 'recorded on this head' }) });
      if (decision.kind !== 'base') return true;
      if (!recorded) {
        keep(mark, `${check.name} was already red on main — waiting on main repair #${repair ?? ''}`);
        return false;
      }
      const ended = repair === undefined ? overNow(check.name, mark) : '';
      if (ended !== '') over.add(ended);
      return ended !== '';
    });
    const told: PrCheck = over.size === 0 ? check : { ...check, waited: [...over].join(', ') };
    if (remaining.length === incidents.length) return told;
    if (remaining.length === 0) return { ...check, state: 'pending' };
    const evidence = remaining.map((incident) => incident.evidence).join('\n');
    return told.failure === undefined ? { ...told, tail: evidence } : { ...told, failure: { ...told.failure, tail: evidence } };
  });
  return { pr: current, checks: attributed };
};

/** Local merge checks use the same attribution before bounded PR repair as GitHub's jobs. */
export const repairChecks = async (d: PrFixDeps, pr: PrRow, checks: readonly PrCheck[]): Promise<void> => {
  const attributed = await attributePrFailures(d, pr, checks);
  const fresh = attributed.checks.filter((c) => c.state === 'fail' && !pr.seen.includes(`${pr.pushed}:ci:${c.name}`));
  if (fresh.length > 0) await fileFix(d, attributed.pr, { kind: 'fix', checks: fresh, said: [], conflict: false, keys: fresh.map((c) => `${pr.pushed}:ci:${c.name}`) });
};
