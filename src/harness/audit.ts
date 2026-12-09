// **Security scanning under the proof rule** (plan step 3). Every scanner ships a database and weighs 100 MB or
// more; the weight budget forbids one, and the owner's standing rule is proven findings, not noise. So Briefy runs
// the audit the repo already has — `npm audit`, `pnpm audit`, `bun audit` — which reads the lockfile the developer
// committed and asks the same advisory database their own `install` would. Nothing is bundled, nothing runs until
// asked, and the finding is the ecosystem's own, not a guess a model made.
//
// **On demand, and only reported.** A dependency advisory is a fact — a version range with a CVE — so it needs no
// test to be true; but the plan's rule is that a finding **blocks** only when a test or a request proves it, and
// `/audit` is that request. It surfaces what the audit found and never stands in the way of a merge on its own:
// whether a range matters here is the developer's call, and a code-level security finding a review makes is held to
// the same proof gate every other must-fix is (`prove.ts`).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { fields, objectIn } from '../core/json.js';
import { plainly } from '../core/sentences.js';

const run = promisify(execFile);

/** One vulnerable package, as any of the audits reports it. `fix` is the ecosystem's word on whether an upgrade
 *  clears it — a version to move to, "a fix is available", or none yet — left empty where the audit did not say. */
export type Advisory = {
  readonly pkg: string;
  readonly severity: string;
  readonly title: string;
  readonly url: string;
  readonly cwe: readonly string[];
  readonly fix: string;
};

/** The audit a lockfile names: which package manager, and the command that reads its advisories as JSON. `parse`
 *  is null for a manager whose JSON Briefy does not read (yarn's is a different stream), so it says so plainly
 *  rather than mis-reading it. */
type Audit = { readonly pm: string; readonly args: readonly string[]; readonly note: string };
const AUDITS: readonly (readonly [string, Audit])[] = [
  ['package-lock.json', { pm: 'npm', args: ['audit', '--json'], note: '' }],
  ['pnpm-lock.yaml', { pm: 'pnpm', args: ['audit', '--json'], note: '' }],
  ['bun.lock', { pm: 'bun', args: ['audit', '--json'], note: '' }],
  ['bun.lockb', { pm: 'bun', args: ['audit', '--json'], note: '' }],
  ['yarn.lock', { pm: 'yarn', args: [], note: 'run `yarn npm audit` (berry) or `yarn audit` (classic) — Briefy reads npm, pnpm and bun audits' }],
];

/** The audit this checkout has, or null when no lockfile Briefy reads is here. The first lockfile found wins, in
 *  the order above — a repo with two is read as its first, never audited twice. */
export const auditFor = (cwd: string): Audit | null => AUDITS.find(([lock]) => existsSync(join(cwd, lock)))?.[1] ?? null;

const RANK: Readonly<Record<string, number>> = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
/** Where a word the ranking does not know sorts: after everything it does. */
const LAST = 5;
const rankOf = (severity: string): number => RANK[severity] ?? LAST;
const worst = (a: Advisory, b: Advisory): number => rankOf(a.severity) - rankOf(b.severity);

const cvss = z.object({ score: z.number().optional() }).optional();
/** npm and pnpm: `via` holds an advisory object per real finding, or a package name (a string) for a chain to
 *  another vulnerable package — the objects are the findings. `fixAvailable` is `false`, `true`, or the version to
 *  move to. */
const npmVia = z.object({ title: z.string().default(''), url: z.string().default(''), severity: z.string().default(''), cwe: z.array(z.string()).default([]), cvss });
const npmVuln = z.object({ severity: z.string().default(''), fixAvailable: z.union([z.boolean(), z.object({ name: z.string().optional(), version: z.string().optional() })]).default(false), via: z.array(z.union([npmVia, z.string()])).default([]) });
const npmReport = z.object({ vulnerabilities: z.record(z.string(), npmVuln) });

const npmFix = (fix: z.infer<typeof npmVuln>['fixAvailable']): string =>
  fix === false ? 'no fix yet' : fix === true ? 'a fix is available' : `fix: ${[fix.name, fix.version].filter((s) => s !== undefined && s !== '').join('@')}`.replace(/: $/u, '').trim();

const fromNpm = (report: z.infer<typeof npmReport>): readonly Advisory[] =>
  Object.entries(report.vulnerabilities).flatMap(([pkg, v]) =>
    v.via.flatMap((via) => (typeof via === 'string' ? [] : [{ pkg, severity: (via.severity === '' ? v.severity : via.severity).toLowerCase(), title: via.title, url: via.url, cwe: via.cwe, fix: npmFix(v.fixAvailable) }])),
  );

/** bun: a flat map of package name to its advisories, each already an object — no chains, no `fixAvailable`. */
const bunAdvisory = z.object({ title: z.string().default(''), url: z.string().default(''), severity: z.string().default(''), cwe: z.array(z.string()).default([]), cvss });
const bunReport = z.record(z.string(), z.array(bunAdvisory));

const fromBun = (report: z.infer<typeof bunReport>): readonly Advisory[] =>
  Object.entries(report).flatMap(([pkg, list]) => list.map((a) => ({ pkg, severity: a.severity.toLowerCase(), title: a.title, url: a.url, cwe: a.cwe, fix: '' })));

/** The audit's JSON read to one list, whichever manager wrote it — or null where it is not JSON at all. The two
 *  shapes are told apart by the wrapper npm and pnpm put around theirs; bun's is the bare map. Deduped by package
 *  and advisory, because a package pulled in twice is one thing to fix. */
export const parseAudit = (text: string): readonly Advisory[] | null => {
  const obj = objectIn(text);
  if (typeof obj !== 'object' || obj === null) return null;
  const npm = npmReport.safeParse(obj);
  const found = npm.success ? fromNpm(npm.data) : fromBun(bunReport.parse(obj));
  const seen = new Set<string>();
  return found.filter((a) => {
    const key = `${a.pkg}\n${a.url}\n${a.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** How many advisories a report lists before it folds the rest into a count — enough to act on, short enough to read. */
const MOST = 25;
/** How long an audit may take before Briefy stops waiting on the advisory database. */
const AUDIT_MS = 60_000;
/** An audit of a large tree prints a lot of JSON; enough room for it (20 MB). */
const MAX_BUFFER = 20_971_520;

const counts = (adv: readonly Advisory[]): string =>
  Object.keys(RANK)
    .map((sev) => [sev, adv.filter((a) => a.severity === sev).length] as const)
    .filter(([, n]) => n > 0)
    .map(([sev, n]) => `${String(n)} ${sev}`)
    .join(' · ');

const cweOf = (cwe: readonly string[]): string => (cwe.length === 0 ? '' : ` (${cwe.join(', ')})`);

const line = (a: Advisory): string => `- **${a.severity}** \`${a.pkg}\` — ${a.title}${cweOf(a.cwe)}${a.fix === '' ? '' : ` · ${a.fix}`}${a.url === '' ? '' : ` · ${a.url}`}`;

/** The audit's answer: a headline with the count in the words each severity is named in, then a line per advisory
 *  with the package, what it is, and the fix the ecosystem knows of. */
export const auditReport = (pm: string, adv: readonly Advisory[]): string => {
  if (adv.length === 0) return `${pm} audit: no known vulnerabilities`;
  const sorted = [...adv].sort(worst);
  const shown = sorted.slice(0, MOST);
  const more = sorted.length > MOST ? [`… +${String(sorted.length - MOST)} more — run \`${pm} audit\` for all`] : [];
  const many = `${String(adv.length)} ${adv.length === 1 ? 'advisory' : 'advisories'}`;
  return [`${pm} audit — ${many}: ${counts(adv)}`, ...shown.map(line), ...more].join('\n');
};

/** The audit run in the developer's own checkout — it reads the committed lockfile and asks the advisory database,
 *  and runs no package's code. A non-zero exit is how every manager says "found some", so its JSON is on stdout
 *  either way; a manager that is not installed, or a database that cannot be reached, is said plainly. */
/** A `child_process` failure, read off the rejection (which is `unknown`): a non-zero exit still carries the JSON
 *  on `stdout`, and the rest name why it could not run at all. */
const whyFailed = (e: unknown, pm: string): string => {
  const f = fields(e);
  const stdout = typeof f['stdout'] === 'string' ? f['stdout'] : '';
  if (stdout.trim() !== '') return stdout;
  if (f['code'] === 'ENOENT') return `!${pm} is not installed on this machine`;
  if (f['killed'] === true) return `!${pm} audit took too long — the advisory database did not answer`;
  return `!${pm} audit could not run: ${plainly(typeof f['message'] === 'string' ? f['message'] : '')}`;
};

const audited = async (cwd: string, a: Audit): Promise<string> => {
  const heard = await run(a.pm, [...a.args], { cwd, timeout: AUDIT_MS, maxBuffer: MAX_BUFFER }).then((r) => r.stdout, (e: unknown) => whyFailed(e, a.pm));
  if (heard.startsWith('!')) return heard.slice(1);
  const adv = parseAudit(heard);
  return adv === null ? `could not read the ${a.pm} audit output` : auditReport(a.pm, adv);
};

/** `/audit`: the repo's own dependency audit, on demand. */
export const auditRepo = async (cwd: string): Promise<string> => {
  const a = auditFor(cwd);
  if (a === null) return 'no lockfile here to audit — Briefy reads npm, pnpm and bun audits';
  return a.args.length === 0 ? `${a.pm}: ${a.note}` : audited(cwd, a);
};
