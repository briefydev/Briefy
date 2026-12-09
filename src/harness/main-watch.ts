// **Main is never red for long** (the owner, 2026-09-26: "think out of the box … no limits"). The merge gate
// (`pr-gate.ts`) keeps a PR out until it is green with its base — but main moves by other roads too: a teammate's merge,
// a push straight to it, two PRs each green against the main before the other. Nothing noticed; the owner's run 3
// ended on a main with twelve type errors. So every new tip of the default branch on GitHub is checked, jailed, with the
// repo's own declared checks (`merge-after.ts ranIn`). Red, on full-auto including shadow, is one task filed to make
// main green again — reviewed, its own PR, gated; in shadow its merge waits for the owner. On other dials it is said.
//
// **Red alone, or not red** (#184, 2026-10-13: nine of ten heals failed on tests red in a loaded suite and green on their
// own). A test check that stays red names its failing files, and each is run alone first (`red-alone.ts`): green alone,
// nothing is filed — it is said. Still red, the heal names every file and the command that runs only them, so its worker
// never runs the whole suite to find what failed.
//
// **Out of time, not red** (2026-11-24: #4809 was filed for a suite killed at its 5 minutes with nothing failed, on a Mac
// at load 450). A check killed at its cap in both its runs, neither with any mark of a failure in all it printed, proved
// nothing either way: it is said at each new tip, nothing is filed, and nothing is marked green.
//
// **The plan's rules, kept in code** (2026-11-16 audit, `heal-rules.ts`, `heal-charge.ts`): a heal the watch files on its
// own has no request behind it and spends from the day's budget alone, and says so; a heal a task's probe files is
// charged to that task's request. A red whose own error shows the jail, or a tool or service it lacks, refused it is said
// as an environment limit and never healed; and a red a heal already failed on is not healed again until it changes.
import type { EventBus } from '../core/events.js';
import { briefLine } from '../core/intent.js';
import { log } from '../core/log.js';
import { ok, type Result } from '../core/result.js';
import { taskRows, type Store } from '../memory/store.js';
import type { StartTask } from '../tools/types.js';
import type { DeclaredCheck, DeclaredSlowCheck } from './checks.js';
import { tipOff } from './jobs.js';
import { everyLook, type Away, type Looks } from './looks.js';
import type { TipAsk, TipRead } from './main-tip.js';
import { ranIn } from './merge-after.js';
import { printedFailure } from './check-words.js';
import type { Profile } from './modes.js';
import { stillRed, withFiles } from './red-alone.js';
import type { Check } from './verify.js';
import { git } from './results.js';
import { readSlowCheck, type SlowVerdict } from './slow-checks.js';
import { claimIncidentSync, incidentsOf, matchesIncident, type IncidentClaim } from './root-cause.js';
import { healAsk, healOf, healTask, isHealLine, SHORT, type Red } from './heal-line.js';
import { environmentLimit, repeatsOf, type Repeat } from './heal-rules.js';
import { chargeToFinder } from './heal-charge.js';
import { dayIsFull } from './heal-day.js';

export { isHealLine };

const EVERY_MS = 180_000;
/** A red's own words the heal's brief keeps; the gate's slow verdict fits its failures to it (`gate-verdict.mts`). */
export const EVIDENCE_CHARS = 1500;
const ENDED: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);

const redWords = (c: Red): string => {
  if (c.slow !== undefined) {
    const proof = c.evidence.includes('\ngate: check killed by signal ') ? 'recorded' : 'confirmed in isolation';
    // S263: a heal told only where the host log was read it, and its judge refused the read three times.
    return `- \`${c.name}\` fails, ${proof} by the published slow verdict at ${c.slow}; do not rerun this check. That verdict and the log paths in it are host-only proof, not for you to read: what they say is quoted here:\n${c.evidence}`;
  }
  const said = c.evidence.slice(-EVIDENCE_CHARS);
  if (c.alone === undefined) return `- \`${c.name}\` fails:\n${said}`;
  return `- \`${c.name}\` fails in ${String(c.alone.files.length)} test file(s), each red even run alone:\n${c.alone.files.join('\n')}\nRun only them: \`${withFiles(c.alone.run, c.alone.files)}\`\n${said}`;
};

const healLine = (o: { readonly branch: string; readonly sha: string; readonly subject: string; readonly red: readonly Red[] }): string =>
  briefLine({
    task: [`${healOf(o.branch, o.sha)} (after "${o.subject}"). Make it green again with the smallest change that does it:`, ...o.red.map(redWords)].join('\n'),
    constraints: ['fix what fails, change nothing else', `start from ${o.branch} as it is now`],
    doneWhen: ['every declared check passes', 'the fix is committed'],
    mode: 'implement',
  });

/** The red checks, each test check that named its files asked of them alone; a check green alone is dropped. */
const triaged = async (cwd: string, sha: string, checks: readonly DeclaredCheck[], red: readonly Check[]): Promise<readonly Red[]> => {
  const out: Red[] = [];
  for (const c of red) {
    const declared = checks.find((x) => x.name === c.name);
    if (c.failing === undefined || declared === undefined) {
      out.push(c);
      continue;
    }
    const files = await stillRed(git, cwd, { sha, check: declared, files: c.failing });
    if (files.length > 0) out.push({ name: c.name, evidence: c.evidence, alone: { files, run: declared.run } });
  }
  return out;
};

/** Every new tip checked; red is healed on full-auto, including shadow, and said on every other dial. `read` is where
 *  the tip is read: the jobs thread (`main-tip.ts`, scale step 1), or here where a test reads it in this process. */
type Watch = { readonly cwd: string; readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly dial: () => Profile; readonly publishes: () => Promise<boolean>; readonly everyMs?: number; readonly read?: (ask: TipAsk) => Promise<Result<TipRead, string>> };

/** A red check's runs (`ranIn`). */
const RUNS = 2;

/** What is red at the tip: red twice (`ranIn`) and, for a test check that named its files, red alone. [] where nothing
 *  is — said, where the checks were red only with the whole suite. */
const redAt = async (d: Watch, branch: string, sha: string, checks: readonly DeclaredCheck[]): Promise<readonly Red[]> => {
  if (checks.length === 0) return [];
  const cut = new Map<string, number>();
  const bad = (await ranIn(git, d.cwd, { sha, checks, timed: (name, run) => {
    if (run.timedOut && !printedFailure(`${run.stdout}\n${run.stderr}`)) cut.set(name, (cut.get(name) ?? 0) + 1);
  } })).filter((c) => !c.ok);
  const unknown = bad.filter((c) => c.timedOut === true && cut.get(c.name) === RUNS);
  if (unknown.length > 0) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${branch} at ${sha.slice(0, SHORT)}: ${unknown.map((c) => `\`${c.name}\``).join(', ')} ran out of time twice and printed no failure — not known, neither red nor green, so nothing is filed for it. A hang may be the bug: if a later tip says the same, run it yourself, or give it more minutes in .briefy.json` });
  const ranRed = bad.filter((c) => !unknown.includes(c));
  if (ranRed.length === 0) return [];
  const red = await triaged(d.cwd, sha, checks, ranRed);
  if (red.length === 0) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${branch} at ${sha.slice(0, SHORT)}: ${ranRed.map((c) => c.name).join(', ')} red with the whole suite and green alone — the tests, not the code; nothing filed` });
  return red;
};

type Observation = { readonly sha: string; readonly checks: readonly DeclaredSlowCheck[]; tree: string; readonly terminal: Map<string, SlowVerdict>; readonly problems: Map<string, string> };

/** These are observations, never check runs: only terminal verdicts are cached. */
const observeSlow = async (d: Watch, o: Observation): Promise<readonly Red[]> => {
  const red: Red[] = [];
  if (o.checks.every((c) => o.terminal.has(c.name))) return red;
  if (o.tree === '') {
    const tree = await git(d.cwd, ['rev-parse', `${o.sha}^{tree}`]);
    if (!tree.ok) {
      d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `Slow verdict tree unavailable: ${tree.error}` });
      return red;
    }
    o.tree = tree.value.trim();
  }
  for (const check of o.checks) {
    if (o.terminal.has(check.name)) continue;
    const read = await readSlowCheck(d.cwd, check, o.tree);
    if (!read.ok) {
      if (o.problems.get(check.name) !== read.error) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: read.error });
      o.problems.set(check.name, read.error);
      continue;
    }
    o.problems.delete(check.name);
    if (read.value.status !== 'pending') o.terminal.set(check.name, read.value);
    if (read.value.status === 'red') red.push({ name: read.value.name, evidence: read.value.evidence, slow: read.value.path });
  }
  return red;
};

/** Both kinds of red use the same dial and one-heal handling. `away`: the look's wait for the tip's subject, in git. A red
 *  the jail or a missing tool made is said as an environment limit on every dial, and never healed. */
const healOrSay = async (d: Watch, at: { readonly branch: string; readonly sha: string; readonly away: Away }, found: readonly Red[]): Promise<boolean> => {
  const { branch, sha, away } = at;
  const red = withoutLimits(d.bus, { branch, sha }, found);
  if (red.length === 0) return true;
  const held = await away(healHeld(d));
  if (held !== '') {
    const evidence = red.filter((c) => c.slow !== undefined).map(redWords).join('\n');
    d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${branch} is red at ${sha.slice(0, SHORT)}: ${red.map((c) => c.name).join(', ')} failed — ${held}${evidence === '' ? '' : `\n${evidence}`}` });
    return true;
  }
  const subject = await away(subjectAt(d.cwd, sha));
  const repeats = await away(repeatedOf(d.cwd, d.store, { branch, sha, red }));
  // Nothing is awaited from here to the filing, so a heal filed meanwhile, by a restart or a task, is found. One red
  // commit has one open fixer (2026-12-04: #4856 and #4857 were both filed for c7a939b2, three minutes apart): a red
  // the open heal does not name waits for it; slow verdicts keep their wait until its brief says them.
  const active = openHealAt(d.store, branch, sha);
  if (active !== undefined) return red.every((c) => c.slow === undefined || healTask(active.brief).includes(redWords(c)));
  return fileHeal(d, { branch, sha, subject, red, repeats }) !== null;
};

/** **Why Briefy files no heal here on its own**, or '' where it does: the one gate the main watch and a task's probe
 *  share (`base-heal.ts`) — the dial at full-auto, and a repo that publishes (`pr-auto.ts publishes`: an origin on
 *  GitHub, `gh` logged in, no rule refusing a push). The dial is read first, so off full-auto nothing is asked of git. */
export const healHeld = async (d: Pick<Watch, 'dial' | 'publishes'>): Promise<string> => {
  if (d.dial() !== 'full-auto') return '/pr of a fix, or full-auto heals it';
  return (await d.publishes()) ? '' : '/pr of a fix: this repo does not publish, so nothing heals it on its own';
};

/** The reds a heal already failed on with nothing changed since (`heal-rules.ts`), read on the words a heal's brief keeps
 *  of each (`redWords`). Read before `fileHeal`, which awaits nothing. */
export const repeatedOf = (cwd: string, store: Pick<Store, 'tasks'>, o: { readonly branch: string; readonly sha: string; readonly red: readonly Red[] }): Promise<ReadonlyMap<string, Repeat>> =>
  repeatsOf(cwd, store, { ...o, red: o.red.map((c) => (c.slow === undefined ? { ...c, evidence: c.evidence.slice(-EVIDENCE_CHARS) } : c)) });

/** `c` cut to the files `keeps` keeps; a check that names no file is kept or dropped whole, as `keeps(null)` says. */
const cut = (c: Red, keeps: (file: string | null) => boolean): readonly Red[] => {
  if (c.alone === undefined) return keeps(null) ? [c] : [];
  const files = c.alone.files.filter((f) => keeps(f));
  return files.length === 0 ? [] : [{ ...c, alone: { ...c.alone, files } }];
};

/** The reds that are not an environment limit; each that is, said once in one sentence, on `taskId`'s row where a task
 *  found it. A test check keeps the files the jail did not refuse. */
export const withoutLimits = (bus: EventBus, at: { readonly branch: string; readonly sha: string; readonly taskId?: string }, red: readonly Red[]): readonly Red[] => {
  const said: string[] = [];
  const limited = (c: Red, file: string | null): boolean => {
    const line = environmentLimit(c, file);
    if (line !== null) said.push(`${file ?? `\`${c.name}\``} (${line})`);
    return line !== null;
  };
  const kept = red.flatMap((c) => cut(c, (f) => !limited(c, f)));
  if (said.length > 0) bus.emit({ type: 'task.alert', taskId: at.taskId ?? '', kind: 'declared', detail: `${at.branch} at ${at.sha.slice(0, SHORT)}: ${said.join(', ')} — red where the jail, or a tool or service it lacks, refused it: an environment limit, so no heal is filed; check it on the host` });
  return kept;
};

/** The subject of the commit at `sha`, the heal's "after" words: '' where git cannot say it. Read before `fileHeal`,
 *  which awaits nothing. */
export const subjectAt = async (cwd: string, sha: string): Promise<string> => {
  const subject = await git(cwd, ['log', '-1', '--format=%s', sha]);
  return subject.ok ? subject.value.trim() : '';
};

/** An open heal for the incident, even in another affected file. Without incident evidence, retain the older
 *  filename lookup: `redWords` puts each file still red on its own line (S259). */
export const healerOf = (store: Pick<Store, 'tasks'>, file: string, evidence = ''): string | null => {
  const incidents = incidentsOf(evidence).filter((i) => i.files.includes(file));
  return taskRows(store).find((r) => !ENDED.has(r.state) && isHealLine(r.brief) && (incidents.length === 0
    ? healTask(r.brief).split('\n').includes(file)
    : incidents.every((i) => matchesIncident(r.brief, i.signature))))?.id ?? null;
};

/** One heal filed and started from `sha`: the main watch's, and the throw-probe's for a red already on a task's base
 *  (`recourse.ts`, S259). A test file a heal not yet ended names is left to that heal (`healerOf`), looked for here with
 *  nothing awaited before the filing, so two finders side by side file it once. `into`: the branch it lands on, where
 *  that is not the default (a goal's). Each red test file by the task id of the heal that has it, or null where the
 *  store would not take the heal, said. `finder`: the task whose check found the red, whose request the heal is charged
 *  to; absent, the watch found it on its own. `repeats`: reds a failed heal already tried (`repeatedOf`), said, not filed. */
type HealOptions = { readonly branch: string; readonly sha: string; readonly subject: string; readonly red: readonly Red[]; readonly into?: string; readonly finder?: string; readonly repeats?: ReadonlyMap<string, Repeat> };
const incidentReds = (c: Red): readonly { readonly signature: string; readonly red: Red }[] => {
  const incidents = incidentsOf(c.evidence);
  if (incidents.length === 0) return [{ signature: '', red: c }];
  const grouped = incidents.flatMap((incident) => {
    const files = incident.files.filter((f) => c.alone === undefined || c.alone.files.includes(f));
    const red = { ...c, evidence: incidents.length === 1 ? c.evidence : incident.evidence, ...(c.alone === undefined ? {} : { alone: { ...c.alone, files } }) };
    return files.length === 0 ? [] : [{ signature: incident.signature, red }];
  });
  if (c.alone === undefined) return grouped;
  const files = c.alone.files.filter((file) => !incidents.some((incident) => incident.files.includes(file)));
  return files.length === 0 ? grouped : [...grouped, { signature: '', red: { ...c, alone: { ...c.alone, files } } }];
};

/** The heal not yet ended that was filed at this red commit of `branch`, if any. */
const openHealAt = (store: Store, branch: string, sha: string): ReturnType<typeof taskRows>[number] | undefined =>
  taskRows(store).find((r) => !ENDED.has(r.state) && healAsk(r.brief).startsWith(healOf(branch, sha)));

/** The reds not left to another open heal (`healerOf`) and not already tried by a failed one (`repeats`). */
const unheld = (store: Store, o: HealOptions, red: readonly Red[]): { readonly held: ReadonlyMap<string, string>; readonly red: readonly Red[] } => {
  const held = new Map(red.flatMap((c) => (c.alone?.files ?? []).flatMap((f) => {
    const heal = healerOf(store, f, c.evidence);
    return heal === null ? [] : [[f, heal] as const];
  })));
  const tried = (key: string): boolean => o.repeats?.has(key) === true;
  return { held, red: red.flatMap((c) => cut(c, (f) => (f === null ? !tried(c.name) : !held.has(f) && !tried(f)))) };
};

/** One red commit gets at most one open heal: each cause keeps its own incident claim, but the first group filed names
 *  every red at the commit, and the groups after it, or a later look, find that heal open and file nothing. When it
 *  fails, a red it tried is not filed again until it changes (`repeats`); a new tip is looked at afresh. */
export const fileHeal = (d: Pick<Watch, 'cwd' | 'store' | 'bus' | 'start'>, o: HealOptions): ReadonlyMap<string, string> | null => {
  for (const repeat of o.repeats?.values() ?? []) d.bus.emit({ type: 'task.alert', taskId: repeat.heal, kind: 'declared', detail: repeat.said });
  const groups = new Map<string, Red[]>();
  for (const { signature, red } of o.red.flatMap(incidentReds)) groups.set(signature, [...(groups.get(signature) ?? []), red]);
  const all = unheld(d.store, o, o.red).red;
  const filed = [...groups].map(([signature, red]) => healOrJoin(d, { ...o, red }, signature, all));
  return filed.includes(null) ? null : new Map(filed.flatMap((m) => [...(m ?? [])]).reverse());
};

/** One cause's group: filed, or left to the heal already open at this commit. A map's earlier entry wins (`reverse`). */
const healOrJoin = (d: Pick<Watch, 'cwd' | 'store' | 'bus' | 'start'>, o: HealOptions, signature: string, all: readonly Red[]): ReadonlyMap<string, string> | null => {
  const open = openHealAt(d.store, o.branch, o.sha);
  if (open === undefined) return fileHealGroup(d, o, signature, all);
  return new Map(o.red.flatMap((c) => c.alone?.files ?? []).map((f) => [f, open.id] as const));
};

const claimHeal = (d: Pick<Watch, 'cwd' | 'store' | 'bus' | 'start'>, o: HealOptions, signature: string, all: readonly Red[]): IncidentClaim => {
  const line = healLine({ ...o, red: all.length > 0 ? all : o.red });
  const file = (brief: string): Result<string, Error> => {
    // Charged to its finder's request in the same transaction: a heal is never on an allowance of its own (`heal-charge.ts`).
    const task = d.store.transaction(() => {
      const made = d.store.addTask(brief, 'implement');
      if (!made.ok || o.finder === undefined) return made;
      const charged = chargeToFinder(d.store, made.value, { taskId: o.finder, repo: d.cwd });
      return charged.ok ? made : charged;
    });
    if (!task.ok) return task;
    if (o.into !== undefined) d.store.updateTask(task.value, { landsOn: o.into });
    d.bus.emit({ type: 'task.created', taskId: task.value, brief, compiled: null });
    d.start(task.value, brief, 'implement', { from: o.sha });
    return ok(task.value);
  };
  if (signature !== '') return claimIncidentSync({ store: d.store, bus: d.bus, file }, { signature, line });
  const filed = file(line);
  return filed.ok ? { kind: 'filed', answer: filed.value } : { kind: 'unavailable', why: filed.error.message };
};

/** `all`: every red at the commit not held or tried, which the heal's line names so it is the commit's one fixer. */
const fileHealGroup = (d: Pick<Watch, 'cwd' | 'store' | 'bus' | 'start'>, o: HealOptions, signature: string, all: readonly Red[]): ReadonlyMap<string, string> | null => {
  const { branch, sha } = o;
  const { held, red } = unheld(d.store, o, o.red);
  const went = `${branch} went red at ${sha.slice(0, SHORT)} (${o.red.map((c) => c.name).join(', ')})`;
  const heldSaid = [...held].map(([f, heal]) => `#${heal} already heals ${f}`).join(', ');
  if (red.length === 0) {
    if (held.size > 0) d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${went} — ${heldSaid}` });
    return held;
  }
  const where = red.flatMap((c) => c.alone?.files ?? []).join(', ');
  if (dayIsFull(d, { said: `${went}${where === '' ? '' : ` in ${where}`}`, what: `${red.map((c) => c.name).join(', ')} ${where}` }, signature)) return held;
  const claim = claimHeal(d, { ...o, red }, signature, all);
  if (claim.kind === 'claimed') {
    d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${went} — repair filing already in progress` });
    return null;
  }
  if (claim.kind === 'reused') {
    d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${went} — reusing ${claim.work} ${claim.id}` });
    return new Map([...held, ...red.flatMap((c) => (c.alone?.files ?? []).map((f) => [f, claim.id] as const))]);
  }
  if (claim.kind === 'unavailable') {
    d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${branch} at ${sha.slice(0, SHORT)}: cannot file heal: ${claim.why}` });
    return null;
  }
  const charged = o.finder === undefined ? 'on the day’s budget alone, as no request found it' : `charged to #${o.finder}’s request`;
  d.bus.emit({ type: 'task.alert', taskId: claim.answer, kind: 'declared', detail: `${went} — healing it in #${claim.answer}, ${charged}${heldSaid === '' ? '' : `; ${heldSaid}`}` });
  return new Map([...held, ...red.flatMap((c) => (c.alone?.files ?? []).map((f) => [f, claim.answer] as const))]);
};

export const watchMain = (d: Watch): Looks => {
  let checked = '';
  let observation: Observation = { sha: '', checks: [], tree: '', terminal: new Map(), problems: new Map() };
  let waiting: readonly Red[] = [];
  const read = d.read ?? tipOff;
  const look = async (away: Away): Promise<void> => {
    if (!(await away(d.publishes()))) return;
    const tip = await away(read({ cwd: d.cwd, checked }));
    if (!tip.ok) {
      log(`main-watch: the tip was not read (${tip.error}); the next look reads it again`);
      return;
    }
    const { branch, sha, contract } = tip.value;
    if (sha === null) return;
    if (contract !== null) {
      checked = sha;
      waiting = [];
      observation = { sha, checks: contract.source === 'malformed' ? [] : contract.slowChecks ?? [], tree: '', terminal: new Map(), problems: new Map() };
      if (contract.source === 'malformed') {
        d.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${branch} at ${sha.slice(0, SHORT)}: ${contract.note}` });
        return;
      }
      waiting = await away(redAt(d, branch, sha, contract.checks));
    }
    waiting = [...waiting, ...await away(observeSlow(d, observation))];
    if (waiting.length === 0) return;
    if (await healOrSay(d, { branch, sha, away }, waiting)) waiting = [];
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'main-watch');
};
