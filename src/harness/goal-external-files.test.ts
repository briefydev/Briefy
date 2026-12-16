import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { goalInputs, stageExternalGoalReferences } from './goal-external-files.js';

vi.mock('node:os', { spy: true });

// The implementation owns this module. Keeping the import dynamic lets the acceptance tests typecheck
// before the builder adds it, while the shape at the boundary is checked on every call.
const moduleName = ['./goal-external-files.js'].join('');
const spanSchema = z.object({
  text: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});
const referenceSchema = spanSchema.extend({ matches: z.array(z.string()) });
const missingSchema = spanSchema.extend({ resolved: z.string() });
const inspectedSchema = z.object({ found: z.array(referenceSchema), missing: z.array(missingSchema) });
const stagedSchema = z.object({
  found: z.array(referenceSchema.extend({ stored: z.array(z.string()) })),
  missing: z.array(missingSchema),
});
type Options = { readonly repo: string; readonly home: string };
type Inspected = z.infer<typeof inspectedSchema>;
type Staged = z.infer<typeof stagedSchema>;
type Api = {
  readonly stageExternalGoalReferences: (words: string, options: Options & { readonly goalFiles: string }) => Promise<unknown>;
};

const api = async (): Promise<Api> => z.object({
  stageExternalGoalReferences: z.custom<Api['stageExternalGoalReferences']>((value) => typeof value === 'function'),
}).parse(await import(moduleName));

const inspect = async (words: string, options: Options): Promise<Inspected> =>
  inspectedSchema.parse(await stage(words, { ...options, goalFiles }));
const stage = async (words: string, options: Options & { readonly goalFiles: string }): Promise<Staged> =>
  stagedSchema.parse(await (await api()).stageExternalGoalReferences(words, options));

let root: string;
let repo: string;
let home: string;
let outside: string;
let goalFiles: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'briefy-goal-inputs-'));
  repo = join(root, 'repo');
  home = join(root, 'person');
  outside = join(root, 'pictures');
  goalFiles = join(root, 'goal-files', 'g176');
  mkdirSync(repo);
  mkdirSync(home);
  mkdirSync(join(outside, 'p1'), { recursive: true });
  writeFileSync(join(outside, 'p1', 'a.png'), 'red original');
  writeFileSync(join(outside, 'p1', 'b.png'), 'blue original');
  writeFileSync(join(repo, 'local.png'), 'tracked stand-in');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const span = (words: string, text: string): { readonly text: string; readonly start: number; readonly end: number } => {
  const start = words.indexOf(text);
  if (start < 0) throw new Error(`fixture lacks ${text}`);
  return { text, start, end: start + text.length };
};

it('filesystem fixture probes identify an external file, folder, and glob with their original spans and resolved matches', async () => {
  const file = join(outside, 'p1', 'a.png');
  const folder = join(outside, 'p1');
  const glob = join(outside, 'p1', '*.png');
  const words = `Compare ${file} with ${folder} and ${glob}.`;
  const result = await inspect(words, { repo, home });
  expect(result).toEqual({
    found: [
      { ...span(words, file), matches: [file] },
      { ...span(words, folder), matches: [folder] },
      { ...span(words, glob), matches: [file, join(outside, 'p1', 'b.png')] },
    ],
    missing: [],
  });
});

it('a goal whose words name external files gives its workers copies in its goal folder', async () => {
  const original = join(outside, 'p1', 'a.png');
  const words = `Use ${original} as the comparison image alongside / and ~ prose.`;
  const result = await stage(words, { repo, home, goalFiles });
  expect(result.missing).toEqual([]);
  expect(result.found).toHaveLength(1);
  const stored = result.found[0]?.stored[0];
  expect(stored?.startsWith(`${goalFiles}/`)).toBe(true);
  expect(stored === undefined ? '' : readFileSync(stored, 'utf8')).toBe('red original');
});

it('g176 Pictures glob resolves every original and keeps the source line span without opening the real g176 path', async () => {
  const glob = join(outside, 'p1', '*.png');
  const words = `Pictures: ${glob} (not in git; read them from that path)`;
  const result = await inspect(words, { repo, home });
  expect(result.found).toHaveLength(1);
  expect(result.found[0]).toMatchObject(span(words, glob));
  expect(result.found[0]?.matches).toEqual([join(outside, 'p1', 'a.png'), join(outside, 'p1', 'b.png')]);
  expect(result.missing).toEqual([]);
});

it('goal folder staging places every glob match there for jailed workers to read', async () => {
  const glob = join(outside, 'p1', '*.png');
  const result = await stage(`Pictures: ${glob}`, { repo, home, goalFiles });
  const stored = result.found[0]?.stored ?? [];
  expect(stored).toHaveLength(2);
  expect(stored.every((path) => path.startsWith(`${goalFiles}/`) && existsSync(path))).toBe(true);
  expect(stored.map((path) => readFileSync(path, 'utf8')).sort()).toEqual(['blue original', 'red original']);
});

it('an external folder is copied with its children into the goal folder', async () => {
  const folder = join(outside, 'p1');
  const result = await stage(`Compare with ${folder}`, { repo, home, goalFiles });
  const stored = result.found.flatMap((reference) => reference.stored);
  expect(stored).toHaveLength(1);
  const savedFolder = stored[0] ?? '';
  expect(savedFolder.startsWith(`${goalFiles}/`)).toBe(true);
  expect(readFileSync(join(savedFolder, 'a.png'), 'utf8')).toBe('red original');
  expect(readFileSync(join(savedFolder, 'b.png'), 'utf8')).toBe('blue original');
});

it('filing a goal reports missing references alongside the existing inputs it staged', async () => {
  const absent = join(outside, 'p1', 'absent.png');
  const absentGlob = join(outside, 'p1', '*.jpg');
  const words = `Compare ${absent} and ${absentGlob} with ${join(outside, 'p1', 'a.png')}.`;
  const result = await stage(words, { repo, home, goalFiles });
  expect(result.missing).toEqual([
    { ...span(words, absent), resolved: absent },
    { ...span(words, absentGlob), resolved: absentGlob },
  ]);
  expect(result.found.map((reference) => reference.text)).toEqual([join(outside, 'p1', 'a.png')]);
  vi.mocked(homedir).mockReturnValue(home);
  const bus = createBus();
  expect(await goalInputs({ repo, bus }, 'g176', [words, ''])).toEqual({
    ok: false, error: `External work inputs not found: ${absent}, ${absentGlob}`,
  });
  const logged = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const again = await goalInputs({ repo, bus }, 'g176', [words], 'again');
  expect(again.ok ? again.value(`${absent} and ${absentGlob}`) : again.error).toBe(`${absent} and ${absentGlob}`);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining(
    `External work inputs not found and never copied, left as written: ${absent}, ${absentGlob}\n`,
  ));
});

// Track 1 (the owner, 2026-11-29): a drop is `@<path>` in the line, and a phone's picture is kept in Briefy's drops —
// the one folder under Briefy's home that holds the person's own files.
it('stages a dropped mention and a picture in Briefy’s drops, and nothing else of Briefy’s home', async () => {
  const dropped = join(outside, 'p1', 'a.png');
  mkdirSync(join(paths.home, 'drops'), { recursive: true });
  const picture = join(mkdtempSync(join(paths.home, 'drops', 'goal-')), '7-sent-1.jpg');
  writeFileSync(picture, 'phone picture');
  const state = join(mkdtempSync(join(paths.home, 'goal-state-')), 'kept.txt');
  writeFileSync(state, 'briefy state');
  const result = await stage(`Use @${dropped}, @${picture} and ${state}`, { repo, home, goalFiles });
  expect(result.found.map((ref) => ref.text)).toEqual([dropped, picture]);
  expect(result.found.map((ref) => readFileSync(ref.stored[0] ?? '', 'utf8'))).toEqual(['red original', 'phone picture']);
});

it('empty goal input returns an empty state and excludes URLs and repository-local paths', async () => {
  const words = `Read https://example.test/assets/p1/*.png, local.png, and ${join(repo, 'local.png')} in this repo.`;
  expect(await inspect(words, { repo, home })).toEqual({ found: [], missing: [] });
  expect(await inspect('', { repo, home })).toEqual({ found: [], missing: [] });
});

it.each(['a / b', '~', '~/.', '"~/.."', '../', '../person', '"/tmp/.."'])('stages %s as prose without copying or error', async (words) => {
  expect(await inspect(words, { repo, home })).toEqual({ found: [], missing: [] });
  expect(await stage(words, { repo, home, goalFiles })).toEqual({ found: [], missing: [] });
  expect(existsSync(goalFiles)).toBe(false);
});

it.each(['repo', 'home'] as const)('skips ancestors of %s and their symlink aliases, including glob matches', async (kind) => {
  const parent = kind === 'repo' ? repo : home;
  const nested = join(parent, 'nested');
  mkdirSync(nested);
  const options = { repo, home, [kind]: nested, goalFiles };
  const alias = join(outside, 'ancestor');
  symlinkSync(parent, alias);
  for (const words of [parent, alias, join(outside, 'ancestor*')]) {
    expect(await inspect(words, options)).toEqual({ found: [], missing: [] });
    expect(await stage(words, options)).toEqual({ found: [], missing: [] });
    expect(existsSync(goalFiles)).toBe(false);
  }
});

it('filesystem errors reach the caller instead of being swallowed as an empty result', async () => {
  const noRepo = join(root, 'removed-repo');
  const loaded = await api();
  await expect(loaded.stageExternalGoalReferences(`Read ${join(outside, 'p1', 'a.png')}`, { repo: noRepo, home, goalFiles })).rejects.toThrow();
  const result = await goalInputs({ repo: noRepo, bus: createBus() }, 'g176', ['Read the inputs', '']);
  const missingRepo: unknown = expect.stringMatching(/^Could not prepare work inputs: .*ENOENT/u);
  expect(result).toEqual({ ok: false, error: missingRepo });
  expect(result.ok ? '' : result.error).toContain(noRepo);
});

it('invalid input is refused rather than interpreted against the process working directory', async () => {
  const path = join(outside, 'p1', 'a.png');
  const loaded = await api();
  await expect(loaded.stageExternalGoalReferences(`Read ${path}`, { repo: 'relative-repo', home, goalFiles })).rejects.toThrow();
  await expect(loaded.stageExternalGoalReferences(`Read ${path}`, { repo, home: 'relative-home', goalFiles })).rejects.toThrow();
  await expect(loaded.stageExternalGoalReferences('Read \0', { repo, home, goalFiles })).rejects.toThrow('Work input contains a null byte');
  await expect(loaded.stageExternalGoalReferences(`Read ${path}`, { repo: path, home, goalFiles })).rejects.toThrow(`Work repository is not a folder: ${path}`);
});

it('quoted, home-relative, and escaping relative paths retain their typed source spans and absolute matches', async () => {
  const spaced = join(outside, 'p1', 'red board.png');
  writeFileSync(spaced, 'space in path');
  const atHome = join(home, 'reference.png');
  writeFileSync(atHome, 'home image');
  const escaped = '../pictures/p1/a.png';
  const homeText = '~/reference.png';
  const words = `Open "${spaced}", '${homeText}', and ${escaped}.`;
  const result = await inspect(words, { repo, home });
  expect(result.found).toEqual([
    { ...span(words, spaced), matches: [spaced] },
    { ...span(words, homeText), matches: [atHome] },
    { ...span(words, escaped), matches: [resolve(repo, escaped)] },
  ]);
  expect(result.missing).toEqual([]);
});

it('g268 system and store evidence never becomes an input, while bounded handovers survive unreadable inputs', async () => {
  // Seq 813032, 2026-11-08 02:03: slash-containing evidence copied a system binary
  // directory, hit unreadable sudo, and rejected preparation before the planner.
  // Stand-ins for the PATH folder and store never open the owner's state.
  const tools = join(root, 'tools');
  const bin = join(root, 'path-alias');
  mkdirSync(tools);
  symlinkSync(tools, bin);
  writeFileSync(join(bin, 'git'), 'binary evidence');
  writeFileSync(join(bin, 'sudo'), 'unreadable binary');
  const state = join(home, '.briefy');
  const movedState = join(root, 'moved-state');
  mkdirSync(movedState);
  symlinkSync(movedState, state);
  writeFileSync(join(state, 'briefy.sqlite'), 'store must stay private');
  const homeAlias = join(root, 'home-alias');
  symlinkSync(home, homeAlias);
  const options = { repo, home: homeAlias, goalFiles };
  const storeAlias = join(outside, 'store-alias');
  symlinkSync(state, storeAlias);
  const input = join(outside, 'p1');
  symlinkSync(state, join(input, 'state'));
  symlinkSync(tools, join(input, 'tools'));
  symlinkSync(paths.home, join(input, 'runtime-state'));
  writeFileSync(join(input, 'git-log.txt'), 'owner log');
  const notes = join(home, 'notes');
  const gitFolder = join(home, 'git');
  mkdirSync(notes);
  mkdirSync(gitFolder);
  writeFileSync(join(notes, 'git-workflow.md'), 'owner workflow');
  writeFileSync(join(gitFolder, 'git'), 'owner notes');
  const unreadable = join(outside, 'unreadable.png');
  writeFileSync(unreadable, 'unreadable input');
  const huge = join(outside, 'huge.png');
  writeFileSync(huge, '');
  truncateSync(huge, 65 * 1024 * 1024);
  const evidence = `Evidence: shell PATH folders /usr/bin, /bin, /usr/sbin, /sbin, ${bin}; git binaries /usr/bin/git and ${join(bin, 'git')}; store ${paths.db} and ${join(state, 'briefy.sqlite')}.`;
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`);
  vi.mocked(homedir).mockReturnValue(homeAlias);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  chmodSync(unreadable, 0);
  try {
    expect(await inspect(evidence, options)).toEqual({ found: [], missing: [] });
    expect(await stage(evidence, options)).toEqual({ found: [], missing: [] });
    expect(existsSync(goalFiles)).toBe(false);
    const { formOf } = await import('../ui/forms.js');
    const bus = createBus();
    const notices: unknown[] = [];
    bus.subscribe((event) => {
      if (event.type.startsWith('goal.input-')) notices.push({ event, form: formOf(event) });
    });
    expect(await goalInputs({ repo, bus }, 'g268', [evidence, ''])).toMatchObject({ ok: true });
    const words = `${evidence}\nCompare ${input} with ${unreadable} and ${unreadable}; use ${huge} and ${storeAlias}, ~/notes/git-workflow.md and ~/git/.`;
    const result = await stage(words, options);
    expect({ copied: result.found.map((ref) => ref.text), missing: result.missing }).toEqual({
      copied: [input, '~/notes/git-workflow.md', '~/git/'], missing: [],
    });
    const saved = result.found[0]?.stored[0] ?? '';
    expect(readFileSync(join(saved, 'a.png'), 'utf8')).toBe('red original');
    expect(readFileSync(join(saved, 'git-log.txt'), 'utf8')).toBe('owner log');
    expect(['state', 'tools', 'runtime-state'].map((name) => existsSync(join(saved, name)))).toEqual([false, false, false]);
    expect(readFileSync(result.found[1]?.stored[0] ?? '', 'utf8')).toBe('owner workflow');
    expect(readFileSync(join(result.found[2]?.stored[0] ?? '', 'git'), 'utf8')).toBe('owner notes');
    const failingWords = `${evidence}\nUse ${unreadable} and ${unreadable} and ${huge}.`;
    expect(await goalInputs({ repo, bus }, 'g268', [failingWords, ''])).toMatchObject({ ok: true });
    const denied: unknown = expect.stringMatching(/EACCES|EPERM|permission denied/iu);
    const tooLarge = 'Work inputs exceed 1024 entries or 67108864 bytes';
    const unchanged: unknown = expect.stringContaining('left as written');
    expect(notices).toMatchObject([
      { event: { type: 'goal.input-warning', goalId: 'g268', source: unreadable, reason: denied },
        form: { kind: 'pair', verb: 'g268', fact: unreadable, result: unchanged } },
      { event: { type: 'goal.input-warning', goalId: 'g268', source: huge, reason: tooLarge },
        form: { kind: 'pair', verb: 'g268', fact: huge, result: unchanged } },
    ]);
    expect(notices).toHaveLength(2);
    const receipt = (source: string): string => join(goalFiles, 'input-warnings', createHash('sha256').update(source).digest('hex'));
    expect(readFileSync(receipt(huge), 'utf8')).toBe(`Could not stage work input ${huge}: ${tooLarge}; left as written\n`);
    expect(readFileSync(receipt(unreadable), 'utf8')).toEqual(expect.stringContaining(`Could not stage work input ${unreadable}: `));
    const warned = [...notices];
    await goalInputs({ repo, bus }, 'g268', [failingWords, '']);
    expect(notices).toEqual(warned);
  } finally {
    chmodSync(unreadable, 0o600);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

it('excludes local two-dot filenames from goal inputs while retaining parent-relative external files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-local-dots-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const local = join(repo, '..board.png'), external = join(root, 'outside.png');
    writeFileSync(local, 'repo image');
    writeFileSync(external, 'external image');
    const escaped = '../outside.png';
    const words = `Compare ${local} with ${escaped}`;
    const result = await stageExternalGoalReferences(words, { repo, home: root, goalFiles: join(root, 'saved') });
    const [copy] = result.found.flatMap((reference) => reference.stored);
    expect(readFileSync(copy ?? '', 'utf8')).toBe('external image');
    expect(result).toMatchObject({
      found: [{ text: escaped, start: words.indexOf(escaped), end: words.length, matches: [external] }],
      missing: [],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
