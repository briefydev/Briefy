// What the watch knows of a PR besides one read of it: whether its repo has a CI, how long GitHub has been quiet on its head,
// and the read made once more right before a merge is sent (`pr-watch.ts`).
import type { PrRow } from '../memory/store.js';
import { sleep } from '../core/time.js';
import { runsOnPr } from './pr-ci.js';
import { decidePr, ranOn, spoken, type PrKnown } from './pr-decide.js';
import type { PrFixDeps } from './pr-fix.js';
import { readPr, type PrView } from './pr-read.js';
import { git } from './results.js';

export type PrKnownDeps = PrFixDeps & { readonly repo: string; /** How long GitHub has to list a head's first check (`QUIET_MS`), shorter in a test. */ readonly quietMs?: number };
/** The watch's own memory beside the rows: what it knows of a read, and a line said once while it runs. */
export type Knowing = { readonly known: (pr: PrRow, view: PrView) => Promise<PrKnown>; readonly once: (line: string) => boolean };

/** A read right before a merge that GitHub has not worked out yet is made again, a few seconds on. */
const UNKNOWN_READS = 3;
const UNKNOWN_MS = 3_000;
/** GitHub lists a push's checks within a minute or two; past this the PR is said to wait on them. */
const QUIET_MS = 300_000;

/** **The PR read once more, right before a merge is sent** (2026-11-24): the card and the local gate take minutes, and a
 *  check that went red, a head that moved or a word said meanwhile is the next read's to act on. */
export const stillReady = async (d: PrKnownDeps & Knowing, pr: PrRow): Promise<PrView | null> => {
  // GitHub works mergeability out when it is first asked after the base moved: the read that asks hears UNKNOWN.
  let again = await readPr(d.gh, d.cwd, pr.number);
  for (let n = 1; n < UNKNOWN_READS && (!again.ok || again.value.mergeable === 'UNKNOWN'); n += 1) {
    await sleep(UNKNOWN_MS);
    again = await readPr(d.gh, d.cwd, pr.number);
  }
  const now = rowNow(d, pr);
  if (!again.ok || now === null) return null;
  return decidePr(again.value, now, await d.known(now, again.value)).kind === 'ready' ? again.value : null;
};

/** A check ran on some head of a PR here: kept on its row, as the next head's empty read writes over the last one's checks. */
const CI_RAN = 'ci-ran';
/** Whether a CI checks this repo's PRs: one ran on a PR watched here, or a workflow on the PR's base runs on pull requests
 *  into it or on every branch's push (`pr-ci.ts`) — a deploy's, a release's or a timer's alone never will. A base that cannot be read is no word that there is none. */
const hasCi = async (d: PrKnownDeps, pr: PrRow): Promise<boolean> => {
  const rows = d.store.prsOf(d.repo);
  if (rows.ok && rows.value.some((row) => row.seen.includes(CI_RAN) || (row.facts?.checks.length ?? 0) > 0)) return true;
  const base = `origin/${pr.base}`, files = await git(d.cwd, ['ls-tree', '--name-only', base, '.github/workflows/']);
  if (!files.ok) return true;
  const read = await Promise.all(files.value.split('\n').filter((f) => f !== '').map((f) => git(d.cwd, ['show', `${base}:${f}`])));
  return read.some((r) => !r.ok || runsOnPr(r.value, pr.base));
};
/** The row as the store has it now, or null where it cannot be read or is gone. */
export const rowNow = (d: Pick<PrKnownDeps, 'store'>, pr: Pick<PrRow, 'workId'>): PrRow | null => {
  const now = d.store.prOf(pr.workId);
  return now.ok ? now.value : null;
};
/** The row as the store has it with that mark: a save stamps the row, and a merge is bound to the row as it is. */
export const rememberCi = (d: PrKnownDeps, pr: PrRow, view: PrView): PrRow => {
  if (ranOn(view) === 0 || pr.seen.includes(CI_RAN) || !d.store.keepPr(pr.workId, { seen: [...pr.seen, CI_RAN] }).ok) return pr;
  return rowNow(d, pr) ?? pr;
};
/** What a read does not say: whether the repo has a CI, and whether GitHub has been quiet on this head for `QUIET_MS`. */
export const knowing = (d: PrKnownDeps): Knowing => {
  const quiet = new Map<string, { readonly head: string; readonly at: number }>();
  const said = new Set<string>();
  const known = async (pr: PrRow, view: PrView): Promise<PrKnown> => {
    if (spoken(view)) { quiet.delete(pr.workId); return { ci: true, waited: false }; }
    const was = quiet.get(pr.workId), at = was?.head === view.head ? was.at : Date.now();
    quiet.set(pr.workId, { head: view.head, at });
    return { ci: await hasCi(d, pr), waited: Date.now() - at >= (d.quietMs ?? QUIET_MS), attended: !d.auto() };
  };
  return { known, once: (line) => !said.has(line) && said.add(line).has(line) };
};
