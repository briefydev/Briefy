// **What is new for the agents you run** (the owner, 2026-12-13: an agent's update and a new model were never said): the
// agent CLIs installed here with a newer release out, and the models a sign-in lists that it never listed before. Looked
// at once a day with Briefy's own release check and each time the model lists land; never at start-up, and never holding
// work. Each is said once: what `/update` listed is kept in the home, and the same version or model is not news again.
// The pill that shows it is `clients/update-pill.ts`'s; nothing here is installed without `/update agents`.
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { CHECK_EVERY_MS, newer } from '../core/update-check.js';
import { cliVersion } from './cli-bins.js';

/** An agent CLI as its own row says it: the file on your PATH, the command that updates it, and the npm package its
 *  releases are in — absent where it has none, so nothing can be said of it before it is updated. */
export type CliRelease = { readonly name: string; readonly file: () => string | null; readonly update: string; readonly pkg?: string };
type Behind = { readonly row: CliRelease; readonly file: string; readonly from: string; readonly to: string };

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
/** The CLI's own update command run as you would run it, its folder first on the PATH. */
const ranUpdate = async (b: Behind): Promise<Result<void, string>> => {
  const env = { ...process.env, PATH: [dirname(b.file), process.env['PATH'] ?? ''].join(delimiter) };
  const ran = await tryCatch(() => promisify(execFile)('/bin/sh', ['-c', b.row.update], { timeout: UPDATE_MS, env }));
  return ran.ok ? ok(undefined) : err(ran.error.message.trim().split('\n').at(-1) ?? 'it failed');
};

export type CliNewsDeps = {
  readonly rows: () => readonly CliRelease[];
  /** The models each sign-in lists now, by family. */
  readonly models: () => Readonly<Record<string, readonly string[]>>;
  /** What was found moved: the pill is read again. */
  readonly changed: () => void;
  readonly file?: string;
  readonly latest?: (pkg: string) => Promise<string | null>;
  readonly update?: (b: Behind) => Promise<Result<void, string>>;
};
export type CliNews = {
  /** The pill's words, or null where nothing is new. */
  readonly words: () => string | null;
  /** The releases asked now — with `daily`, only where a day has passed since they last were. */
  readonly look: (o?: { readonly daily?: true }) => Promise<void>;
  /** The model lists landed: what they list that they never listed before. */
  readonly listed: () => Promise<void>;
  /** Everything new, a line each, and kept as said; '' where nothing is. */
  readonly told: () => Promise<string>;
  /** Every CLI behind its release updated, one after another, and how each went. */
  readonly updateAll: () => Promise<string>;
};

const counted = (n: number, one: string): string => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

export const cliNews = (d: CliNewsDeps): CliNews => {
  const file = d.file ?? join(paths.home, 'agent-news.json');
  const latest = d.latest ?? latestOf, update = d.update ?? ranUpdate;
  let kept: Kept | null = null, behind: readonly Behind[] = [], models: readonly string[] = [];
  const held = async (): Promise<Kept> => {
    if (kept !== null) return kept;
    const read = await tryCatch(async () => shape.parse(JSON.parse(await readFile(file, 'utf8'))));
    kept ??= read.ok ? read.value : { said: {}, seen: {} };
    return kept;
  };
  const keep = async (next: Kept): Promise<void> => {
    kept = next;
    await tryCatch(() => writeFile(file, JSON.stringify(next)));
  };
  const behindOf = async (row: CliRelease): Promise<readonly Behind[]> => {
    const at = row.file();
    if (at === null || row.pkg === undefined) return [];
    const [from, to] = await Promise.all([cliVersion(at), latest(row.pkg)]);
    return from.ok && to !== null && newer(to, from.value) ? [{ row, file: at, from: from.value, to }] : [];
  };
  const fresh = (): readonly Behind[] => behind.filter((b) => kept?.said[b.row.name] !== b.to);
  let asked = 0;
  const look = async (o: { readonly daily?: true } = {}): Promise<void> => {
    if (o.daily === true && Date.now() - asked < CHECK_EVERY_MS) return;
    asked = Date.now();
    await held();
    behind = (await Promise.all(d.rows().map(behindOf))).flat();
    d.changed();
  };
  return {
    words: () => {
      const clis = fresh().length;
      const parts = [...(clis === 0 ? [] : [counted(clis, 'agent update')]), ...(models.length === 0 ? [] : [counted(models.length, 'new model')])];
      return parts.length === 0 ? null : parts.join(' · ');
    },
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
      ];
      if (lines.length === 0) return '';
      const listed = Object.entries(d.models()).map(([family, ids]): [string, string[]] => [family, [...new Set([...(seen[family] ?? []), ...ids])]]);
      await keep({ said: { ...said, ...Object.fromEntries(behind.map((b) => [b.row.name, b.to])) }, seen: { ...seen, ...Object.fromEntries(listed) } });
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
