// **What the chat's own line made, measured on its answer** (the owner, 2026-11-30: Briefy has to rank better than
// the plain agent CLI). A plain agent CLI answers a command with what it printed; it never says what the command left
// in the folder. So, on a turn the person typed, the chat's shell line and its own edit come back with one line per
// media or document file they made or changed: its path in the project and its measures, read by the tools
// `kept-facts.ts` reads a kept file with. Facts only — the chat compares them with what the person asked; nothing here
// reads the request or judges the file. None of it runs while the person has made files off (`core/config.ts featureOff`).
//
// The listing is the project's measurable files, by size and time, before and after the line, walked as the folder
// guard walks (`inspect.ts countFiles`: generated folders and dot folders skipped, `INIT`'s bounds); the measuring is
// held to the same few seconds, past which a file is said "not measured". A reader runs in a read-only jail of the
// file's own folder with no network, by its full path (`kept-probe.ts probeFound`), never in the daemon; a table's rows
// and a text's words are counted here, streamed.
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, relative, sep } from 'node:path';
import { INIT } from '../core/budgets.js';
import { featureOff } from '../core/config.js';
import { err, ok, orError, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { BULK_DIRS } from '../core/secrets.js';
import { within } from '../core/time.js';
import { walkFiles } from '../core/walk.js';
import { plural, secondsSaid } from '../core/words.js';
import type { Tool, ToolContext } from '../tools/types.js';
import { withoutSecrets } from '../workers/env.js';
import { detectJailBackend } from '../workers/jail-backend.js';
import { jailFor } from '../workers/jail.js';
import { factsOf, type Probe } from './kept-facts.js';
import { probeFound } from './kept-probe.js';

/** How long a listing and the measuring of one answer may take: the folder guard's own bound. */
const MEASURE_MS = INIT.countMs;
/** Files said one line each on an answer; past it, one line a folder (the 17-job matrix, 2026-11-30: ten resized
 *  pictures came back as eight lines and "2 more"). */
const SHOWN = 8;
/** Files measured on one answer, a few at a time; the rest are counted. */
const MEASURED = 40;
const AT_ONCE = 8;
/** What a reader may print: ffprobe's JSON of a file with many tracks stays well under it. */
const OUT_BYTES = 4_000_000;

type Kind = 'film' | 'sound' | 'picture' | 'office' | 'table' | 'text';
const KINDS: readonly (readonly [RegExp, Kind])[] = [
  [/\.(?:mp4|m4v|mov|webm|mkv|avi)$/iu, 'film'],
  [/\.(?:mp3|wav|m4a|aac|flac|ogg|opus|aiff?)$/iu, 'sound'],
  [/\.(?:png|jpe?g|gif|webp|tiff?|bmp|heic)$/iu, 'picture'],
  [/\.(?:pdf|pptx|xlsx|xlsm)$/iu, 'office'],
  [/\.(?:csv|tsv)$/iu, 'table'],
  [/\.(?:txt|md|markdown)$/iu, 'text'],
];
const kindOf = (path: string): Kind | undefined => KINDS.find(([named]) => named.test(path))?.[1];

/** The project's measurable files, each with its size and time: null where the walk did not end within the bound. */
export type Listing = ReadonlyMap<string, string>;
export const listing = async (cwd: string, ms = MEASURE_MS): Promise<Listing | null> => {
  const found: string[] = [];
  const walked = walkFiles(cwd, { skip: new Set(BULK_DIRS), maxDepth: INIT.countDepth, limit: INIT.maxFiles }, (e) => {
    if (!e.isDirectory && kindOf(e.name) !== undefined) found.push(e.path);
  }).then(async () => {
    const stamped = await Promise.all(found.map(async (path) => stat(path).then((s) => [path, `${String(s.size)}:${String(s.mtimeMs)}`] as const, () => null)));
    return new Map(stamped.filter((s) => s !== null));
  });
  return within(walked, ms);
};

/** **A reader in a read-only room of the file's own folder**, no network, found by its full path; stopped by `signal`. */
const probeHere = (signal: AbortSignal): Probe | null => {
  const backend = detectJailBackend();
  if (!backend.ok || backend.value === 'off') return null;
  return probeFound((file, args, at) => {
    const jailed = jailFor({ backend: backend.value, worktree: at.dir, home: homedir(), writable: [], readOnly: { root: at.dir, writable: [] }, net: 'none', denied: [], guarded: [at.film], vendor: [] }).wrap(file, args);
    return new Promise((done) => {
      execFile(jailed.file, [...jailed.args], { cwd: at.dir, env: withoutSecrets(), signal, maxBuffer: OUT_BYTES, encoding: 'utf8' }, (error, stdout, stderr) => {
        done({ ok: error === null, out: stdout, said: `${stderr}\n${stdout}`.trim() });
      });
    });
  });
};

type Stream = { readonly codec_type?: unknown; readonly width?: unknown; readonly height?: unknown; readonly avg_frame_rate?: unknown; readonly duration?: unknown };
type Read = { readonly streams: readonly Stream[]; readonly duration: unknown };
const num = (v: unknown): number | null => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n; };
const RATE_DIGITS = 2;
/** `30/1` → 30, `30000/1001` → 29.97. */
const rate = (v: unknown): string | null => {
  const [top, bottom] = typeof v === 'string' ? v.split('/').map(Number) : [];
  return top === undefined || bottom === undefined || !(top > 0) || !(bottom > 0) ? null : String(Number((top / bottom).toFixed(RATE_DIGITS)));
};
const KIND_SAID: Readonly<Record<Kind, string>> = { film: 'a video', sound: 'a sound', picture: 'a picture', office: 'a document', table: 'a table', text: 'a text' };

/** What `ffprobe` printed, read: its tracks and the file's own length; null where it is not its JSON. */
const readOf = (out: string): Read | null => {
  let said: unknown;
  try { said = JSON.parse(out); } catch { return null; }
  if (!isObject(said)) return null;
  return { streams: Array.isArray(said['streams']) ? said['streams'].filter(isObject) : [], duration: isObject(said['format']) ? said['format']['duration'] : undefined };
};

/** The length: the file's own, else its longest track's. */
const lengthOf = (r: Read): string => {
  const lengths = r.streams.map((s) => num(s.duration)).filter((n) => n !== null);
  const seconds = num(r.duration) ?? (lengths.length === 0 ? null : Math.max(...lengths));
  return seconds === null ? 'no length written' : secondsSaid(seconds);
};

/** A film's, a sound's or a picture's measures, by one `ffprobe` read. */
const avOf = async (probe: Probe, file: string, kind: Kind): Promise<Result<string, string>> => {
  const ran = await probe('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--', file], { dir: dirname(file), film: file });
  if (!ran.ok) return err(ran.said.includes('ffprobe: not found') ? 'not measured: ffprobe is not installed' : `does not read as ${KIND_SAID[kind]}`);
  const r = readOf(ran.out);
  if (r === null) return err('not measured: ffprobe did not answer as asked');
  return saidOf(r, kind);
};

/** A read's measures, as its kind says them. */
const saidOf = (r: Read, kind: Kind): Result<string, string> => {
  // A picture of no pixels is none (the matrix's bsort: a JPEG with no JPEG data in it read "0×0").
  const picture = r.streams.find((s) => s.codec_type === 'video' && (num(s.width) ?? 0) > 0 && (num(s.height) ?? 0) > 0);
  const size = picture === undefined ? null : `${String(num(picture.width))}×${String(num(picture.height))}`;
  const sound = r.streams.some((s) => s.codec_type === 'audio');
  if (kind === 'picture') return size === null ? err('does not read as a picture') : ok(size);
  if (kind === 'sound') return sound ? ok(lengthOf(r)) : err('does not read as a sound: it holds no audio track');
  if (size === null) return err('holds no picture');
  const fps = rate(picture?.avg_frame_rate);
  return ok([lengthOf(r), size, ...(fps === null ? [] : [`${fps} fps`]), `sound: ${sound ? 'yes' : 'none'}`].join(' · '));
};

/** A PDF's pages, a deck's slides, a workbook's sheets, by `kept-facts.ts` itself. */
const officeOf = async (probe: Probe, file: string): Promise<Result<string, string>> => {
  const facts = await factsOf(probe, file);
  if (!facts.ok) return facts;
  const f = facts.value;
  if ('pages' in f) return ok(plural(f.pages, 'page'));
  if ('slides' in f) return ok(plural(f.slides, 'slide'));
  return 'sheets' in f ? ok([plural(f.sheets, 'sheet'), plural(f.formulas, 'formula'), plural(f.errors, 'error')].join(' · ')) : err('not measured');
};

/** Each chunk of a file, streamed; stopped by `signal`. */
const streamed = (file: string, signal: AbortSignal, take: (chunk: string) => void): Promise<boolean> =>
  new Promise((done) => {
    const s = createReadStream(file, { encoding: 'utf8', signal });
    s.on('data', (chunk) => { take(String(chunk)); });
    s.on('end', () => { done(true); });
    s.on('error', () => { done(false); });
  });

/** A table's rows (every line that holds anything, a header row too) and its first row's columns, `"…"` read whole. */
const tableOf = async (file: string, signal: AbortSignal): Promise<Result<string, string>> => {
  const by = file.toLowerCase().endsWith('.tsv') ? '\t' : ',';
  let rows = 0, columns = 0, line = '', first = true;
  const ended = (text: string): void => {
    if (text.trim() === '') return;
    rows += 1;
    if (!first) return;
    first = false;
    let quoted = false;
    columns = 1;
    for (const ch of text) if (ch === '"') quoted = !quoted; else if (ch === by && !quoted) columns += 1;
  };
  const read = await streamed(file, signal, (chunk) => {
    const lines = (line + chunk).split('\n');
    line = lines.pop() ?? '';
    for (const l of lines) ended(l);
  });
  ended(line);
  return read ? ok(`${plural(rows, 'row')} · ${plural(columns, 'column')}`) : err('not measured');
};

/** A text's words. */
const wordsOf = async (file: string, signal: AbortSignal): Promise<Result<string, string>> => {
  let words = 0, inWord = false;
  const read = await streamed(file, signal, (chunk) => {
    for (const ch of chunk) {
      const space = /\s/u.test(ch);
      if (!space && !inWord) words += 1;
      inWord = !space;
    }
  });
  return read ? ok(plural(words, 'word')) : err('not measured');
};

/** One file's measures, said as facts, or why it has none. */
const measure = async (file: string, kind: Kind, o: { readonly probe: Probe | null; readonly signal: AbortSignal }): Promise<string> => {
  if (kind === 'table') return orError(await tableOf(file, o.signal));
  if (kind === 'text') return orError(await wordsOf(file, o.signal));
  if (o.probe === null) return 'not measured: this machine has no jail to read it in';
  return orError(kind === 'office' ? await officeOf(o.probe, file) : await avOf(o.probe, file, kind));
};

/** `turnId`: the turn the measures are kept for, for its receipt (`madeThisTurn`). */
export type MeasureOptions = { readonly ms?: number; readonly probe?: Probe | null; readonly signal?: AbortSignal; readonly turnId?: string };

/** **A file measured on a turn, as Briefy measured it**: the turn's receipt reads these (`turn-checked.ts`), never an
 *  answer's words — a command could print a line that reads like one of ours. */
export type MadeFact = { readonly verb: 'made' | 'changed' | 'moved'; readonly path: string; readonly facts: string };
const madeIn = new Map<string, MadeFact[]>();
/** A turn is its folder's: every folder's chat numbers its turns from `t1`, and one daemon runs them all. */
const turnIn = (cwd: string, turnId: string): string => JSON.stringify([cwd, turnId]);
const noteMade = (turn: string, facts: readonly MadeFact[]): void => { if (facts.length > 0) madeIn.set(turn, [...(madeIn.get(turn) ?? []), ...facts]); };
/** What the turn's lines and edits measured, in order, taken once: the turn's end reads it, and forgets it. */
export const madeThisTurn = (cwd: string, turnId: string): readonly MadeFact[] => {
  const turn = turnIn(cwd, turnId), facts = madeIn.get(turn) ?? [];
  madeIn.delete(turn);
  return facts;
};
/** A file made or changed — or moved, from `from`, which is said and not measured: its bytes are as they were. */
export type Changed = { readonly path: string; readonly made: boolean; readonly from?: string };

const inProject = (cwd: string, path: string): string => relative(cwd, path).split(sep).join('/');
const verbOf = (f: Changed): MadeFact['verb'] => (f.from !== undefined ? 'moved' : f.made ? 'made' : 'changed');

/** **The lines for files made, changed or moved**: `made Exports/reel.mp4 · 10.0 s · 1080×1920 · 30 fps · sound: none`,
 *  one a file, sorted by path — or, past `SHOWN`, one a folder naming each file with its measures; a file not measured
 *  within the bound says so. Empty where nothing measurable changed. */
export const madeLines = async (cwd: string, files: readonly Changed[], o: MeasureOptions = {}): Promise<readonly string[]> => {
  const known = files.flatMap((f) => { const kind = kindOf(f.path); return kind === undefined ? [] : [{ ...f, kind }]; }).sort((a, b) => a.path.localeCompare(b.path));
  if (known.length === 0) return [];
  const ms = o.ms ?? MEASURE_MS;
  const stop = new AbortController();
  const signal = o.signal === undefined ? stop.signal : AbortSignal.any([stop.signal, o.signal]);
  const probe = o.probe === undefined ? probeHere(signal) : o.probe;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => { resolve('late'); }, ms); });
  const shown = known.slice(0, MEASURED);
  const facts: string[] = [];
  for (let at = 0; at < shown.length; at += AT_ONCE) {
    facts.push(...await Promise.all(shown.slice(at, at + AT_ONCE).map(async (f) => {
      if (f.from !== undefined) return `from ${inProject(cwd, dirname(f.from)) || 'the folder'}`;
      const said = await Promise.race([measure(f.path, f.kind, { probe, signal }), late]);
      return said === 'late' ? 'not measured' : said;
    })));
  }
  clearTimeout(timer);
  stop.abort();
  const measured = shown.map((f, i) => ({ f, facts: facts[i] ?? 'not measured' }));
  if (o.turnId !== undefined) noteMade(turnIn(cwd, o.turnId), measured.map(({ f, facts: said }) => ({ verb: verbOf(f), path: inProject(cwd, f.path), facts: said })));
  const lines = shown.length <= SHOWN ? measured.map(({ f, facts: said }) => `${verbOf(f)} ${inProject(cwd, f.path)} · ${said}`) : byFolder(cwd, measured);
  return known.length > MEASURED ? [...lines, `and ${plural(known.length - MEASURED, 'more file')} made or changed`] : lines;
};

/** One line a folder and verb: `changed 10 files in images · photo_01.jpg 1080×791, photo_02.jpg 1080×774, …`. */
const byFolder = (cwd: string, measured: readonly { readonly f: Changed; readonly facts: string }[]): readonly string[] => {
  const groups = new Map<string, { readonly verb: string; readonly dir: string; readonly said: string[] }>();
  for (const { f, facts } of measured) {
    const [verb, dir] = [verbOf(f), inProject(cwd, dirname(f.path))];
    const group = groups.get(`${verb} ${dir}`) ?? { verb, dir, said: [] };
    group.said.push(`${basename(f.path)} ${facts}`);
    groups.set(`${verb} ${dir}`, group);
  }
  return [...groups.values()].map((g) => `${g.verb} ${plural(g.said.length, 'file')} in ${g.dir || 'the folder'} · ${g.said.join(', ')}`);
};

/** What changed between two listings: each file new or with another size or time — and a new file whose size and time
 *  are those of one gone, moved from it (`mv` keeps both). */
export const changedSince = (before: Listing, after: Listing): readonly Changed[] => {
  const gone = [...before].filter(([path]) => !after.has(path));
  return [...after].filter(([path, stamp]) => before.get(path) !== stamp).map(([path, stamp]) => {
    if (before.has(path)) return { path, made: false };
    const at = gone.findIndex(([was, kept]) => kept === stamp && basename(was) === basename(path));
    const from = at < 0 ? undefined : gone.splice(at, 1)[0]?.[0];
    return from === undefined ? { path, made: true } : { path, made: true, from };
  });
};

/** **A tool whose answer carries what its run made**: a shell line run on a turn the person typed — never one that only
 *  checks (read-only) or is left running, nor a turn nobody typed. The answer, then one line a file. */
export const measuring = (tool: Tool, config?: string): Tool => ({
  ...tool,
  invoke: async (raw, ctx) => {
    const skip = ctx.turnKind === 'event' || (isObject(raw) && (raw['check'] === true || raw['background'] === true)) || (await featureOff('files', config));
    const before = skip ? null : await listing(ctx.cwd);
    const ran = await tool.invoke(raw, ctx);
    const lines = before === null ? [] : await linesAfter(ctx, before);
    if (lines.length === 0) return ran;
    const facts = lines.join('\n');
    if (ran.ok) return ok(typeof ran.value === 'string' ? `${ran.value}\n${facts}` : ran.value);
    return err(`${ran.error}\n${facts}`);
  },
});

/** The lines for what changed in the project since `before`. */
const linesAfter = async (ctx: ToolContext, before: Listing): Promise<readonly string[]> => {
  const after = await listing(ctx.cwd);
  return after === null ? [] : madeLines(ctx.cwd, changedSince(before, after), ctx.signal === undefined ? { turnId: ctx.turnId } : { signal: ctx.signal, turnId: ctx.turnId });
};

/** **The line for one file the chat's own edit wrote**, on a turn the person typed; null where it is no kind measured. */
export const editMeasured = async (ctx: Pick<ToolContext, 'cwd' | 'turnKind'> & Partial<Pick<ToolContext, 'turnId'>>, edit: { readonly path: string; readonly made: boolean }, config?: string): Promise<string | null> => {
  if (ctx.turnKind === 'event' || kindOf(edit.path) === undefined || (await featureOff('files', config))) return null;
  return (await madeLines(ctx.cwd, [edit], ctx.turnId === undefined ? {} : { turnId: ctx.turnId }))[0] ?? null;
};
