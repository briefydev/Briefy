// **What is new for the agents you run** (the owner, 2026-12-13: an agent's update and a new model were never said): the
// agent CLIs installed here with a newer release out, and the models a sign-in lists that it never listed before. Looked
// at once a day with Briefy's own release check and each time the model lists land; never at start-up, and never holding
// work. Each is said once: what `/update` listed is kept in the home, and the same version or model is not news again.
// The pill that shows it is `clients/update-pill.ts`'s; nothing here is installed without `/update agents`.
import { spawn } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { CHECK_EVERY_MS, newer } from '../core/update-check.js';
import { asLaunched } from '../workers/owner-mark.js';
import { cliVersion } from './cli-bins.js';
import { plainCounts, type PlainCounts } from './plain-output.js';

/** An agent CLI as its own row says it: the file on your PATH, the command that updates it, and the npm package its
 *  releases are in — absent where it has none, so nothing can be said of it before it is updated. */
export type CliRelease = { readonly name: string; readonly file: () => string | null; readonly update: string; readonly pkg?: string; /** The capability id its plain output is counted under (`plain-output.ts`). */ readonly id?: string };
type Behind = { readonly row: CliRelease; readonly file: string; readonly from: string; readonly to: string };
const counted = (n: number, one: string, after = ''): string => `${String(n)} ${one}${n === 1 ? '' : 's'}${after === '' ? '' : ` ${after}`}`;
/** A CLI whose installed version sends kinds of output Briefy shows only plainly. */
type Drift = { readonly row: CliRelease; readonly version: string; readonly kinds: number };

const driftOf = async (row: CliRelease, counts: PlainCounts): Promise<readonly Drift[]> => {
  const at = row.file();
  if (at === null || row.id === undefined) return [];
  const version = await cliVersion(at);
  const kinds = version.ok ? Object.keys(counts[row.id]?.[version.value] ?? {}).length : 0;
  return version.ok && kinds > 0 ? [{ row, version: version.value, kinds }] : [];
};
const driftLine = (d: Drift): string => `${d.row.name} ${d.version} sends ${counted(d.kinds, 'kind')} of output Briefy shows only plainly`;

/** Each installed CLI's drift, a line each: what `briefy doctor` says. A note, never a hold. */
export const driftLines = async (rows: readonly CliRelease[], file?: string): Promise<readonly string[]> => {
  const counts = await plainCounts(file);
  return (await Promise.all(rows.map((row) => driftOf(row, counts)))).flat().map(driftLine);
};

/** The package an npm install command names. */
export const packageIn = (update: string): string | undefined => /^npm i -g (\S+)$/u.exec(update)?.[1];

const shape = z.object({ said: z.record(z.string(), z.string()).default({}), seen: z.record(z.string(), z.array(z.string())).default({}) });
type Kept = z.infer<typeof shape>;

const ASK_MS = 10_000, UPDATE_MS = 600_000;
/** The newest release of an npm package, off the registry's own page for it. */
const latestOf = async (pkg: string): Promise<string | null> => {
  const got = await tryCatch(async () => z.object({ version: z.string() }).parse(await (await fetch(`https://registry.npmjs.org/${pkg}/latest`, { signal: AbortSignal.timeout(ASK_MS) })).json()));
  return got.ok ? got.value.version : null;
};
/** `command` run in a shell that outlives this daemon: a restart half way stopped an install that had already moved the
 *  old CLI aside, and left none. Its output goes to `log`, so nothing it writes waits on a reader that has gone. */
export const ranApart = async (command: string, env: NodeJS.ProcessEnv, log: string): Promise<Result<void, string>> => {
  const out = await tryCatch(() => open(log, 'w'));
  if (!out.ok) return err(out.error.message);
  const ended = await tryCatch(() => new Promise<number | null>((done, failed) => {
    const child = spawn('/bin/sh', ['-c', command], { detached: true, stdio: ['ignore', out.value.fd, out.value.fd], timeout: UPDATE_MS, env: asLaunched(env) });
    child.once('error', failed).once('exit', done);
  }));
  await tryCatch(() => out.value.close());
  if (!ended.ok) return err(ended.error.message);
  if (ended.value === 0) return ok(undefined);
  const said = await tryCatch(() => readFile(log, 'utf8'));
  const last = said.ok ? (said.value.trim().split('\n').at(-1) ?? '') : '';
  return err(last === '' ? 'it failed' : last);
};
/** The CLI's own update command run as you would run it, its folder first on the PATH. */
const ranUpdate = (b: Behind): Promise<Result<void, string>> =>
  ranApart(b.row.update, { ...process.env, PATH: [dirname(b.file), process.env['PATH'] ?? ''].join(delimiter) }, join(paths.home, 'agent-update.log'));

type CliNewsDeps = {
  readonly rows: () => readonly CliRelease[];
  /** The models each sign-in lists now, by family. */
  readonly models: () => Readonly<Record<string, readonly string[]>>;
  /** What was found moved: the pill is read again. */
  readonly changed: () => void;
  readonly file?: string;
  readonly latest?: (pkg: string) => Promise<string | null>;
  readonly update?: (b: Behind) => Promise<Result<void, string>>;
  /** Where the plain output counts are kept, when not the home's. */
  readonly plain?: string;
};
export type CliNews = {
  /** The pill's words, or null where nothing is new. */
  readonly words: () => string | null;
  /** How many of what the pill counts are agent CLIs behind their release: what `/update agents` can bring up to date. */
  readonly updates: () => number;
  /** The releases asked now — with `daily`, only where a day has passed since they last were. */
  readonly look: (o?: { readonly daily?: true }) => Promise<void>;
  /** The model lists landed: what they list that they never listed before. */
  readonly listed: () => Promise<void>;
  /** Everything new, a line each, and kept as said; '' where nothing is. */
  readonly told: () => Promise<string>;
  /** Every CLI behind its release updated, one after another, and how each went. */
  readonly updateAll: () => Promise<string>;
};

export const cliNews = (d: CliNewsDeps): CliNews => {
  const file = d.file ?? join(paths.home, 'agent-news.json');
  const latest = d.latest ?? latestOf, update = d.update ?? ranUpdate;
  let kept: Kept | null = null, behind: readonly Behind[] = [], models: readonly string[] = [], drift: readonly Drift[] = [];
  const held = async (): Promise<Kept> => {
    if (kept !== null) return kept;
    const read = await tryCatch(async () => shape.parse(JSON.parse(await readFile(file, 'utf8'))));
    kept ??= read.ok ? read.value : { said: {}, seen: {} };
    return kept;
  };
  const keep = async (next: Kept): Promise<void> => {
    kept = next;
    await tryCatch(() => writeOwnerOnly(file, JSON.stringify(next)));
  };
  const behindOf = async (row: CliRelease): Promise<readonly Behind[]> => {
    const at = row.file();
    if (at === null || row.pkg === undefined) return [];
    const [from, answered] = await Promise.all([cliVersion(at), latest(row.pkg)]);
    // No answer is not "up to date": a release found before stands until the CLI has reached it.
    const to = answered ?? behind.find((b) => b.row.name === row.name)?.to ?? null;
    return from.ok && to !== null && newer(to, from.value) ? [{ row, file: at, from: from.value, to }] : [];
  };
  const fresh = (): readonly Behind[] => behind.filter((b) => kept?.said[b.row.name] !== b.to);
  const driftKey = (d: Drift): readonly [string, string] => [`plain:${d.row.name}`, `${d.version}:${String(d.kinds)}`];
  const newDrift = (): readonly Drift[] => drift.filter((d) => kept?.said[driftKey(d)[0]] !== driftKey(d)[1]);
  let asked = 0;
  const look = async (o: { readonly daily?: true } = {}): Promise<void> => {
    if (o.daily === true && Date.now() - asked < CHECK_EVERY_MS) return;
    asked = Date.now();
    await held();
    behind = (await Promise.all(d.rows().map(behindOf))).flat();
    const counts = await plainCounts(d.plain);
    drift = (await Promise.all(d.rows().map((row) => driftOf(row, counts)))).flat();
    d.changed();
  };
  return {
    words: () => {
      const clis = fresh().length;
      const drifted = newDrift().length;
      const parts = [...(clis === 0 ? [] : [counted(clis, 'agent update')]), ...(models.length === 0 ? [] : [counted(models.length, 'new model')]), ...(drifted === 0 ? [] : [counted(drifted, 'agent', 'shown plainly')])];
      return parts.length === 0 ? null : parts.join(' · ');
    },
    updates: () => fresh().length,
    look,
    listed: async () => {
      const { said, seen } = await held();
      const now = Object.entries(d.models()).filter(([, ids]) => ids.length > 0);
      // A sign-in's first list is what it has always had, not news.
      const first = now.filter(([family]) => seen[family] === undefined);
      if (first.length > 0) await keep({ said, seen: { ...seen, ...Object.fromEntries(first.map(([family, ids]) => [family, [...ids]])) } });
      models = [...new Set(now.flatMap(([family, ids]) => ids.filter((id) => kept?.seen[family]?.includes(id) === false)))];
      d.changed();
    },
    told: async () => {
      const { said, seen } = await held();
      const lines = [
        ...behind.map((b) => `${b.row.name} ${b.to} is out · you have ${b.from} · ${b.row.update}`),
        ...(behind.length === 0 ? [] : ['/update agents updates them all · an agent at work keeps the version it started on']),
        ...(models.length === 0 ? [] : [`New models: ${models.join(', ')} · /model picks one`]),
        ...newDrift().map(driftLine),
      ];
      if (lines.length === 0) return '';
      const listed = Object.entries(d.models()).map(([family, ids]): [string, string[]] => [family, [...new Set([...(seen[family] ?? []), ...ids])]]);
      await keep({ said: { ...said, ...Object.fromEntries(behind.map((b) => [b.row.name, b.to])), ...Object.fromEntries(drift.map(driftKey)) }, seen: { ...seen, ...Object.fromEntries(listed) } });
      models = [];
      d.changed();
      return lines.join('\n');
    },
    updateAll: async () => {
      await look();
      const lines: string[] = [];
      for (const b of behind) {
        const ran = await update(b);
        const now = await cliVersion(b.row.file() ?? b.file);
        lines.push(ran.ok && now.ok && now.value !== b.from ? `${b.row.name} updated: ${b.from} → ${now.value}` : `${b.row.name} is still ${b.from}: ${ran.ok ? `${b.row.update} changed nothing` : ran.error}`);
      }
      await look();
      return lines.length === 0 ? 'every agent installed here is on its latest release' : lines.join('\n');
    },
  };
};
