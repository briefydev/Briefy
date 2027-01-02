import { createHash } from 'node:crypto';
import { link, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { commitFiles, headSha, tempDir, tempRepo } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import { emptyReport } from '../workers/report.js';
import { freshStore } from './fixture.js';
import { keeping } from './kept.js';
import { failedLine } from '../core/check-words.js';
import { useReceipts } from './receipts.js';
import { verifiedCheck } from './verified-check.js';
import { verifyWorktree, type Check } from './verify.js';

const VIDEO = 'out/final.mp4';
const BYTES = 'not really a video';
const SHA = createHash('sha256').update(BYTES).digest('hex');
const render = { name: 'render', keeps: [VIDEO] };
const green: Check = { name: 'render', ok: true, evidence: 'rendered' };
/** Where a store keeps the film, as the verdict says it — under its fingerprint, by the name the check gave it — and
 *  as a path on this machine. */
const AT = join(SHA.slice(0, 2), SHA, 'final.mp4');
const copyIn = (store: string): string => join(store, AT);
/** The film as a check says it kept: its path, its fingerprint, its size, and where the store has it. */
const KEPT = { path: VIDEO, sha256: SHA, bytes: BYTES.length, at: AT };

/** A checkout the render has run in, and an empty store: `made` is what the run left at the declared path — the file,
 *  nothing, a link to a file outside, a second name of a file outside, or the file in a folder that is a link out. */
const rendered = async (made: 'the file' | 'nothing' | 'a link out' | 'a second name of a file outside' | 'its folder linked out') => {
  const [cwd, store, away] = [await tempDir(), await tempDir(), await tempDir()];
  const outside = join(away, 'final.mp4');
  await writeFile(outside, 'a secret');
  if (made === 'its folder linked out') await symlink(away, join(cwd, 'out'));
  else await mkdir(join(cwd, 'out'));
  if (made === 'the file') await writeFile(join(cwd, VIDEO), BYTES);
  if (made === 'a link out') await symlink(outside, join(cwd, VIDEO));
  if (made === 'a second name of a file outside') await link(outside, join(cwd, VIDEO));
  return { cwd, store, stored: async () => (await readdir(store, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name) };
};

afterEach(() => {
  useReceipts();
});

describe('a check keeps the files it makes', () => {
  it('copies a declared file into the store under its fingerprint and names it on the check', async () => {
    const t = await rendered('the file');
    const kept = await keeping(t.cwd, render, green, { store: t.store });
    expect(kept).toEqual({ ...green, kept: [KEPT] });
    // The verdict's event carries it, so the store holds which file this exact run made.
    expect(verifiedCheck(kept).kept).toEqual(kept.kept);
    expect(await readFile(copyIn(t.store), 'utf8')).toBe(BYTES);
    // The same bytes kept again are the same file: one copy, and no half-written one beside it.
    await keeping(t.cwd, render, green, { store: t.store });
    expect(await t.stored()).toEqual(['final.mp4']);
  });

  it.each([
    ['nothing', {}, 'render passed, and it made no out/final.mp4'],
    ['a link out', {}, 'render passed, and out/final.mp4 is a link; only a plain file is kept'],
    ['a second name of a file outside', {}, 'render passed, and out/final.mp4 has a second name elsewhere; only a file that is the checkout’s alone is kept'],
    ['its folder linked out', {}, 'render passed, and out/final.mp4 does not lie in the checkout itself; only a file of the checkout is kept'],
    ['the file', { maxBytes: 3 }, 'render passed, and out/final.mp4 is 1 KB, past the 1 KB a kept file may be'],
  ] as const)('turns the check red where the run left %s', async (made, limit, said) => {
    const t = await rendered(made);
    const kept = await keeping(t.cwd, render, green, { store: t.store, ...limit });
    expect([kept.ok, kept.evidence.split('\n')[0], kept.kept]).toEqual([false, said, undefined]);
    // Red by Briefy's word, not the run's: the failed row says why, never the passing run's last line.
    expect(failedLine(kept)).toBe(said);
    expect(await t.stored()).toEqual([]);
  });

  it('refuses a declared path that leaves the checkout', async () => {
    const t = await rendered('the file');
    const kept = await keeping(t.cwd, { name: 'render', keeps: ['../key'] }, green, { store: t.store });
    expect([kept.ok, kept.evidence.split('\n')[0]]).toEqual([false, 'render passed, and its declaration names ../key, which is not a path inside the checkout']);
  });

  it('leaves alone a check that keeps nothing, did not pass, or carries what its receipt kept', async () => {
    const t = await rendered('nothing');
    const red: Check = { ...green, ok: false }, reused: Check = { ...green, reused: true, kept: [{ path: VIDEO, sha256: SHA, bytes: 1 }] };
    expect(await keeping(t.cwd, { name: 'lint' }, green, { store: t.store })).toBe(green);
    expect(await keeping(t.cwd, render, red, { store: t.store })).toBe(red);
    expect(await keeping(t.cwd, render, reused, { store: t.store })).toBe(reused);
  });

  // The person's switch (`/settings files off`, `core/config.ts featureOff`), read off the config as each check passes.
  it('keeps nothing while made files are off: the check stays green and says so, and on again it keeps', async () => {
    const t = await rendered('the file');
    const config = join(await tempDir(), 'config.json');
    await writeFile(config, JSON.stringify({ off: ['files'] }));
    const off = await keeping(t.cwd, render, green, { store: t.store, config });
    expect(off).toEqual({ ...green, evidence: 'rendered\n· made files are off, so none was kept · /settings files on turns them on' });
    expect(await t.stored()).toEqual([]);
    // A check that declares no file says nothing of it; a file the run never left is not missed either.
    expect(await keeping(t.cwd, { name: 'lint' }, green, { store: t.store, config })).toBe(green);
    expect((await keeping((await rendered('nothing')).cwd, render, green, { store: t.store, config })).ok).toBe(true);
    await writeFile(config, JSON.stringify({ off: [] }));
    expect((await keeping(t.cwd, render, green, { store: t.store, config })).kept).toEqual([KEPT]);
  });
});

describe('a kept film is measured before it is kept', () => {
  const FILM = { seconds: 3, width: 1920, height: 1080, sound: false };
  const reads = (seconds: number) => () => Promise.resolve({ ok: true, out: JSON.stringify({ format: { duration: String(seconds) }, streams: [{ codec_type: 'video', width: 1920, height: 1080 }] }), said: '' });
  const noReader = () => Promise.resolve({ ok: false, out: '', said: 'ffprobe: not found' });
  const span: [number, number] = [2.5, 3.5];
  const declared = { name: 'render', keeps: [{ file: VIDEO, seconds: span, sound: false }] };

  it('says its measures on the check where they meet the declaration, read off its own copy in a room of its own', async () => {
    const t = await rendered('the file');
    const ran: { readonly program: string; readonly dir: string; readonly film: string }[] = [];
    // The reader answers; the sheet's maker writes its picture in the room, as ffmpeg does.
    const probe = async (program: string, args: readonly string[], at: { readonly dir: string; readonly film: string }) => {
      ran.push({ program, ...at });
      if (program === 'ffmpeg') await writeFile(args.at(-1) ?? '', 'a picture');
      return program === 'ffmpeg' ? { ok: true, out: '', said: '' } : reads(3)();
    };
    expect((await keeping(t.cwd, declared, green, { store: t.store, probe })).kept).toEqual([{ ...KEPT, facts: FILM, sheet: join(dirname(AT), 'sheet.png') }]);
    // Both programs were given one room under the store's parts, and the copy in it: never the checkout, never the place it is kept.
    const [reader, maker] = ran;
    expect(ran.map((one) => one.program)).toEqual(['ffprobe', 'ffmpeg']);
    expect([reader?.dir.startsWith(join(t.store, 'parts')), reader?.film === join(reader?.dir ?? '', 'final.mp4'), maker?.dir === reader?.dir]).toEqual([true, true, true]);
    // The room is gone; the film and its sheet are where the fingerprint puts them.
    expect((await t.stored()).sort()).toEqual(['final.mp4', 'sheet.png']);
    expect(await readFile(join(t.store, dirname(AT), 'sheet.png'), 'utf8')).toBe('a picture');
  });

  it('keeps a measured film with no sheet where none could be made', async () => {
    const t = await rendered('the file');
    const probe = (program: string) => (program === 'ffmpeg' ? Promise.resolve({ ok: false, out: '', said: 'ffmpeg: not found' }) : reads(3)());
    expect((await keeping(t.cwd, declared, green, { store: t.store, probe })).kept).toEqual([{ ...KEPT, facts: FILM }]);
  });

  it('leaves a film another task kept where a later keeping of the same bytes is refused', async () => {
    const t = await rendered('the file');
    await keeping(t.cwd, render, green, { store: t.store, probe: reads(3) });
    await writeFile(join(t.cwd, 'out/other.mp4'), BYTES);
    const refused = await keeping(t.cwd, { name: 'render', keeps: [{ file: 'out/other.mp4', seconds: span }] }, green, { store: t.store, probe: reads(10) });
    expect([refused.ok, await t.stored()]).toEqual([false, ['final.mp4']]);
  });

  it.each([
    ['a film of another length', declared, reads(10), 'render passed, and out/final.mp4 is 10.0 s, where it is declared 2.5 to 3.5 s'],
    ['measures nobody can take here', declared, noReader, 'render passed, and out/final.mp4 could not be measured: ffprobe is not installed'],
    ['measures of a kind Briefy has none for', { name: 'render', keeps: [{ file: 'out/model.xlsx', seconds: span }] }, reads(3), 'render passed, and out/model.xlsx is declared with measures Briefy cannot take of this kind of file'],
  ])('turns the check red on %s, and stores nothing', async (_what, check, probe, said) => {
    const t = await rendered('the file');
    await writeFile(join(t.cwd, 'out/model.xlsx'), BYTES);
    const kept = await keeping(t.cwd, check, green, { store: t.store, probe });
    expect([kept.ok, kept.evidence.split('\n')[0], await t.stored()]).toEqual([false, said, []]);
  });

  it('keeps a film that declares no measure where there is no reader, with none said', async () => {
    const t = await rendered('the file');
    expect((await keeping(t.cwd, render, green, { store: t.store, probe: noReader })).kept).toEqual([KEPT]);
  });
});

describe('the verifier keeps what a declared check made', () => {
  it('says the kept file on the check, and says it again from the receipt without running it', async () => {
    const store = freshStore();
    useReceipts({ findReceipt: store.findReceipt, keepReceipt: store.keepReceipt });
    const cwd = await tempRepo(), runs = join(await tempDir(), 'runs');
    const check = { name: 'render', run: `mkdir -p out && printf '%s' '${BYTES}' > ${VIDEO} && echo ran >> '${runs}'`, keeps: [VIDEO] };
    await commitFiles(cwd, { '.briefy.json': JSON.stringify({ checks: [check] }), '.gitignore': 'out/\n' }, 'the checks');
    const base = headSha(cwd);
    await commitFiles(cwd, { 'scene.html': '<h1>Title</h1>\n' }, 'the work');
    const verified = async () => {
      const v = await verifyWorktree({ cwd, repo: cwd, base, mode: 'implement', report: emptyReport({ summary: 'the work', changes: [{ path: 'scene.html', kind: 'added', note: '' }] }), jail: unjailed() });
      const ran = v.checks.find((c) => c.name === 'render');
      return [ran?.ok, ran?.reused === true, ran?.kept?.map((file) => [file.path, file.sha256, file.bytes])];
    };
    expect(await verified()).toEqual([true, false, [[VIDEO, SHA, BYTES.length]]]);
    expect(await verified()).toEqual([true, true, [[VIDEO, SHA, BYTES.length]]]);
    expect((await readFile(runs, 'utf8')).trim().split('\n')).toEqual(['ran']);
    // A receipt whose file is gone from the store proves nothing kept: the check runs again and keeps it anew.
    await rm(join(paths.artifacts, SHA.slice(0, 2), SHA), { recursive: true });
    expect(await verified()).toEqual([true, false, [[VIDEO, SHA, BYTES.length]]]);
    expect((await readFile(runs, 'utf8')).trim().split('\n')).toEqual(['ran', 'ran']);
  }, 60_000);
});
