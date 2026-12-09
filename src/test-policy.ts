// The test rule, held by a check (AGENTS.md "Tests and evals", owner, 2026-10-20): CI runs 20 evals at most, each with
// a one-line reason, and an eval is for a whole user flow, so each one CI runs — and each new one, numbered above
// E171 — names its flow in a `// User flow:` line of its header. A rule only written down was 115 CI evals by then.
//
// What CI runs is every set `.github/workflows/ci.yml` names (`npm run eval:<set>`, `<SET>_EVALS="…"` in
// `scripts/evals.sh`), all counted: capping CI_EVALS alone left 27 timing evals in CI beside it, 46 in all. The reasons
// are the `# eN: why` comment lines straight above each set's line; a header is the run of `//` lines an eval's entry
// opens with. `npm run tests:policy` runs it, in the gate and in `check`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** An eval's folder name, and the comment lines its entry opens with. */
export type EvalHead = { readonly name: string; readonly header: string };

const CI_CAP = 20;
/** The newest eval when the rule landed: every eval numbered above it names its flow, in CI or not. */
const LAST_BEFORE_RULE = 171;
const EVAL_NAME = /^e(\d+)[a-z]*$/u;
const SET_LINE = /^([A-Z0-9]+_EVALS)="([^"]*)"$/u;
/** A set the workflow runs: `npm run eval:<set>` (package.json's `scripts/evals.sh <set>`) or the script itself. */
const RUNS = /(?:npm run eval:|scripts\/evals\.sh )([a-z0-9]+)/gu;
const REASON = /^#\s*(e\d+[a-z]*):\s*(\S.*)$/u;
const FLOW = /^\/\/ User flow: \S/mu;

/** The `//` lines a file opens with, up to its first line that is not one. */
export const headerOf = (text: string): string => {
  const lines = text.split('\n');
  const end = lines.findIndex((l) => !l.startsWith('//'));
  return lines.slice(0, end === -1 ? lines.length : end).join('\n');
};

/** The `# eN: why` lines in the run of comment lines straight above line `at`. */
const reasonsAbove = (lines: readonly string[], at: number): ReadonlyMap<string, string> => {
  const reasons = new Map<string, string>();
  for (let i = at - 1; i >= 0 && (lines[i] ?? '').startsWith('#'); i--) {
    const m = REASON.exec(lines[i] ?? '');
    if (m?.[1] !== undefined && m[2] !== undefined) reasons.set(m[1], m[2]);
  }
  return reasons;
};

type EvalSet = { readonly name: string; readonly evals: readonly string[]; readonly reasons: ReadonlyMap<string, string> };

/** The sets the workflow runs, each once, in its order; a commented-out line runs nothing. */
const setsRun = (workflow: string): readonly string[] => {
  const live = workflow.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  return [...new Set([...live.matchAll(RUNS)].map((m) => m[1] ?? ''))];
};

/** Set `set`'s evals and the reason given each, read off `scripts/evals.sh`; null when it has no `<SET>_EVALS="…"` line. */
const evalSet = (script: string, set: string): EvalSet | null => {
  const name = `${set.toUpperCase()}_EVALS`;
  const lines = script.split('\n');
  const at = lines.findIndex((l) => SET_LINE.exec(l)?.[1] === name);
  if (at === -1) return null;
  const evals = (SET_LINE.exec(lines[at] ?? '')?.[2] ?? '').split(/\s+/u).filter((e) => e !== '');
  return { name, evals, reasons: reasonsAbove(lines, at) };
};

/** Every way the sets CI runs and the evals' headers break the rule, one line each; empty when they keep it. */
export const policyBreaks = (script: string, workflow: string, heads: readonly EvalHead[]): readonly string[] => {
  const read = setsRun(workflow).map((set) => ({ set, found: evalSet(script, set) }));
  const sets = read.flatMap((r) => (r.found === null ? [] : [r.found]));
  const inCi = new Set(sets.flatMap((s) => s.evals));
  const byName = new Map(heads.map((h) => [h.name, h]));
  const above = (name: string): boolean => Number(EVAL_NAME.exec(name)?.[1] ?? 0) > LAST_BEFORE_RULE;
  const runs = sets.map((s) => s.name).join(' + ');
  return [
    ...read.filter((r) => r.found === null).map((r) => `CI runs the ${r.set} set and scripts/evals.sh has no ${r.set.toUpperCase()}_EVALS="…" line`),
    ...(inCi.size > CI_CAP ? [`CI runs ${String(inCi.size)} evals (${runs}), at most ${String(CI_CAP)}: move the rest to MORE_EVALS`] : []),
    ...sets.flatMap((s) => s.evals.filter((e) => !s.reasons.has(e)).map((e) => `${e} is in ${s.name} with no "# ${e}: why" line above it`)),
    ...sets.flatMap((s) => [...s.reasons.keys()].filter((e) => !s.evals.includes(e)).map((e) => `"# ${e}:" gives a reason for an eval ${s.name} does not run`)),
    ...sets.flatMap((s) => s.evals.filter((e) => !byName.has(e)).map((e) => `${e} is in ${s.name} and has no src/evals/${e}/run.ts`)),
    ...heads
      .filter((h) => (inCi.has(h.name) || above(h.name)) && !FLOW.test(h.header))
      .map((h) => `src/evals/${h.name} has no "// User flow:" line in its header (${inCi.has(h.name) ? 'a CI eval' : `numbered above e${String(LAST_BEFORE_RULE)}`})`),
  ];
};

/** Each eval folder under `root` with the header of its entry, `run.ts` or `run.tsx`. */
export const evalHeads = (root: string): readonly EvalHead[] =>
  readdirSync(root)
    .filter((name) => EVAL_NAME.test(name))
    .sort()
    .flatMap((name) => {
      const entry = ['run.ts', 'run.tsx'].map((f) => join(root, name, f)).find((f) => existsSync(f));
      return entry === undefined ? [] : [{ name, header: headerOf(readFileSync(entry, 'utf8')) }];
    });
