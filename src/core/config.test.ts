import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { githubSaid, publishingDoor, PUBLISHING_SAID } from './config.js';
import { DEFAULT_CONFIG, featureOff, featureOn, featureSaid, featuresSaid, heldConfig, rolesIn, onConfigNote, PHONE_OFF, readConfig, relayOf, unreadFields, writeConfig } from './config.js';
import { featureWord, FEATURES } from './features.js';
import { dialledHere } from './profile.js';
import { KEYS } from '../providers/keys.js';
import { isPlanChat } from '../providers/logins.js';

// Every read is the real one; the spy only counts which files were read. `rename` is the last step of a write, so a
// test can land another process's write just after Briefy's; `writeFile` is its middle, so a test can hold it there.
vi.mock('node:fs/promises', async (real: () => Promise<typeof import('node:fs/promises')>) => {
  const fs = await real();
  return { ...fs, readFile: vi.fn(fs.readFile), chmod: vi.fn(fs.chmod), writeFile: vi.fn(fs.writeFile), rename: vi.fn(fs.rename) };
});
/** The settings version this build writes: how many steps a file of its own has had. */
const VERSION = DEFAULT_CONFIG.version;
const readsOf = (path: string): number => vi.mocked(readFile).mock.calls.filter(([file]) => file === path).length;
/** The marks the memory answers for this file, and how many times the file has been read once it answered. */
const heldMarks = async (path: string): Promise<readonly [string, number]> => [(await heldConfig(path)).marks, readsOf(path)];

describe('config', () => {
  it('reads an absent or broken file as "not chosen" and round-trips a choice', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-')), 'config.json');
    const defaults = { version: VERSION, nativeCodex: { enabled: false, stopAt: null, noticeReset: 0, noticeChoice: '', ordinaryAllowed: null, spendStopped: false }, front: null, policy: 'balanced', pin: '', pins: {}, roles: {}, review: 'on', suggest: 'on', theme: 'clay', repos: [], archived: [], fullAuto: [], dials: {}, dialsHere: {}, efforts: {}, workerModels: {}, planMoves: {}, publishing: {}, prefer: {}, fastMode: '', modelFallback: '', keepChat: '', prReviews: [], issuesOff: [], hookIn: {}, linearTeams: {}, marks: 'dots', slack: { folder: '', user: '', channel: '' }, schedules: [], sizes: {}, limits: {}, relay: { url: '', id: '', pushTickets: [], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 }, endpoints: [], keys: {}, envSecrets: {}, workerReads: [], keyGoals: {}, keyLimits: {}, context: [], browser: { port: 0, token: '', always: '' }, onboarding: { toured: '', tips: [] }, learn: { idle: false, decisions: false }, update: { check: true, auto: true, prices: true, latest: '', checkedAt: 0, snoozedUntil: 0, snoozes: 0, ran: '' }, whenOut: {}, scale: { egressThread: true, egressTokens: true, tunnels: null, pinLocal: true, releaseRooms: true, holderBundle: true, holderTolerant: true, rollingUpdate: true, weighFootprint: true, countFollowsMemory: false, subscriptions: true, keptCards: true }, off: [] };
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false });
    expect((await writeConfig(path, { front: 'x:y' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false, front: 'x:y' });
    // A patch merges over what is already there: choosing a model never forgets the policy (A6).
    expect((await writeConfig(path, { policy: 'plan-only' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false, front: 'x:y', policy: 'plan-only' });
    // Where a dial was set is read apart from the dial: what cannot be read says nowhere, and costs nothing else.
    for (const [kept, read] of [[{ '/a': 7, '/b': 'manual' }, { '/a': '', '/b': 'manual' }], ['x', { '': '' }]] as const) {
      const odd = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-')), 'config.json');
      await writeFile(odd, JSON.stringify({ version: VERSION, dials: { '/a': 'manual' }, dialsHere: kept }));
      expect(await readConfig(odd)).toMatchObject({ dials: { '/a': 'manual' }, dialsHere: read });
    }
    // Whether the position that stands counts for the user's own work: one nobody moved does, and one that could not be read does not.
    for (const [text, now, counts] of [
      ['{}', 'full-auto', true], ['{"dials":{"/a":"manual"}}', 'manual', true], ['{"dials":{"/a":"full-auto"},"dialsHere":{"/a":""}}', 'full-auto', false],
      ['{"dialsHere":"x"}', 'full-auto', false], ['{"dials":"x"}', 'full-auto', false], ['{"dials":{"/a":"x"}}', 'full-auto', false], ['not settings', 'full-auto', false],
    ] as const) {
      const odd = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-')), 'config.json');
      await writeFile(odd, text);
      const before = await readConfig(odd);
      // The file written in the place of one that could not be read says so too.
      await writeConfig(odd, { theme: 'clay' });
      expect([text, ...[before, await readConfig(odd)].map((c) => dialledHere(c, '/a', now))]).toEqual([text, counts, counts]);
    }
    // The cockpit's dragged edges, by folder (T20): a field left out reads as absent, and a bad one costs only itself.
    expect((await writeConfig(path, { sizes: { '/a': { sidebar: 30, dock: 12 } } })).ok).toBe(true);
    expect((await readConfig(path)).sizes).toEqual({ '/a': { sidebar: 30, dock: 12 } });
  });

  it('round-trips the kept chat answer beside model fallback without losing old settings', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-chat-')), 'config.json');
    const saved = { front: 'openai-api:gpt-5.6-luna', modelFallback: 'wait', roles: { '/a': { reviewer: 'codex' } } };
    await writeFile(path, JSON.stringify(saved));
    const old = await readConfig(path);
    expect(old).toMatchObject({ ...saved, keepChat: '', theme: 'clay' });
    expect((await writeConfig(path, { keepChat: 'keep' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...old, keepChat: 'keep' });
    expect((await writeConfig(path, { modelFallback: 'move' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...old, keepChat: 'keep', modelFallback: 'move' });
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ ...saved, keepChat: 'keep', modelFallback: 'move' });
    // A malformed answer costs only that field, and a later explicit answer can replace it.
    await writeFile(path, JSON.stringify({ ...saved, keepChat: true }));
    expect(await readConfig(path)).toEqual(old);
    expect((await writeConfig(path, { keepChat: 'move' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...old, keepChat: 'move' });
  });

  it('retains earlier plan chat choices as enabled, persists the migration and honors an explicit off', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-plan-chat-')), 'config.json');
    const front = KEYS.map((k) => `${k.plan.family}:kept-model`).find(isPlanChat);
    if (front === undefined) throw new Error('no plan chat family');
    for (const old of [{ front }, { roles: { '/project': { front } } }]) {
      await writeFile(path, JSON.stringify(old));
      expect(await readConfig(path)).toMatchObject({ ...old, planChat: true });
      expect(await writeConfig(path, { theme: 'clay' })).toEqual({ ok: true, value: undefined });
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ ...old, planChat: true });
      expect(await writeConfig(path, { planChat: false })).toEqual({ ok: true, value: undefined });
      expect(await readConfig(path)).toMatchObject({ ...old, planChat: false });
    }
    await writeFile(path, JSON.stringify({ roles: { '/project': { worker: front } } }));
    expect((await readConfig(path)).planChat).toBe(false);
    await writeFile(path, JSON.stringify({ front, planChat: 'maybe' }));
    expect((await readConfig(path)).planChat).toBe(false);
  });

  // E7: `archived` was called `forgotten` for the five days `/repo forget` existed. A file written by that build
  // is the developer's only record of which repos they had put away, so the old key is read once — and the new
  // one wins where a file somehow carries both.
  it('reads a config written before the list was called archived', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-old-'));
    const before = join(dir, 'config.json');
    await writeFile(before, JSON.stringify({ repos: ['/a'], forgotten: ['/b'] }));
    expect((await readConfig(before)).archived).toEqual(['/b']);
    const both = join(dir, 'both.json');
    await writeFile(both, JSON.stringify({ forgotten: ['/b'], archived: ['/c'] }));
    expect((await readConfig(both)).archived).toEqual(['/c']);
  });

  // T44: the one kept answer was `browser.ownAlways: true`; it reads as `always: 'own'` once, the new field wins
  // where a file carries both, and false was never a kept answer.
  it('reads a config written before the kept browser door was a word', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-door-'));
    const before = join(dir, 'config.json');
    await writeFile(before, JSON.stringify({ browser: { port: 4, token: 't', ownAlways: true } }));
    expect((await readConfig(before)).browser).toEqual({ port: 4, token: 't', always: 'own' });
    const both = join(dir, 'both.json');
    await writeFile(both, JSON.stringify({ browser: { ownAlways: true, always: 'door' } }));
    expect((await readConfig(both)).browser.always).toBe('door');
    const off = join(dir, 'off.json');
    await writeFile(off, JSON.stringify({ browser: { ownAlways: false } }));
    expect((await readConfig(off)).browser.always).toBe('');
  });

  // Own calls in the worker's own session are the one way (wave 7): a folder's old `ownCalls` word, `off` too, is read
  // as nothing — no error, no note, no field kept back — and the next write leaves it out.
  it('reads a config that said own calls off as any other, and drops the word on its next write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-own-')), path = join(dir, 'config.json');
    await writeFile(path, JSON.stringify({ repos: ['/a'], efforts: { '/a': 'high' }, ownCalls: { '/a': 'off', '/b': 'on' } }));
    const read = await readConfig(path);
    expect([read.repos, read.efforts['/a'], unreadFields(read), 'ownCalls' in read]).toEqual([['/a'], 'high', [], false]);
    expect((await writeConfig(path, read)).ok).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('ownCalls');
  });

  // A folder that said own calls off chatted on `front`, the one chat kept for every folder: that choice carries over.
  it('carries the chat an own-calls-off folder chatted on into that folder\'s own choice', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-chat-before-')), 'config.json');
    await writeFile(path, JSON.stringify({ front: 'ollama:qwen3:8b', ownCalls: { '/a': 'off', '/b': 'on', '/c': 'off' }, roles: { '/a': { reviewer: 'r' }, '/c': { front: 'cli:x' } } }));
    expect((await readConfig(path)).roles).toEqual({ '/a': { reviewer: 'r', front: 'ollama:qwen3:8b' }, '/c': { front: 'cli:x' } });
    expect((await writeConfig(path, { marks: 'symbols' })).ok).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ roles: { '/a': { reviewer: 'r', front: 'ollama:qwen3:8b' }, '/c': { front: 'cli:x' } } });
  });

  // The leg cap is gone (2026-12-13): a saved `limits.legs` is read as nothing — no error, no note — and the next write
  // leaves it out, the limits beside it standing.
  it('reads a config that capped a task’s legs as any other, and drops the cap on its next write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-legs-')), path = join(dir, 'config.json');
    await writeFile(path, JSON.stringify({ repos: ['/a'], limits: { legs: 4, workers: 3 } }));
    const saved = await readConfig(path);
    expect([saved.repos, saved.limits, unreadFields(saved)]).toEqual([['/a'], { workers: 3 }, []]);
    expect((await writeConfig(path, saved)).ok).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty('limits.legs');
  });

  // Every config written while the choice stood holds it, off or on: named as unread, it would mark every user's settings.
  it.each([false, true])('takes the local vision model’s choice (%s) out of a config as it reads it, and names nothing unread', async (local) => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-eye-')), 'config.json');
    await writeFile(path, JSON.stringify({ version: 4, repos: ['/a'], marks: 'symbols', eye: { local } }));
    const read = await readConfig(path);
    expect([read.repos, read.marks, unreadFields(read)]).toEqual([['/a'], 'symbols', []]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: VERSION, repos: ['/a'], marks: 'symbols' });
  });

  // The developer drive, 2026-12-10: a second repo asked "choose who answers" again.
  it('gives a folder never set up the one chat every other folder chose, and keeps every folder’s own', () => {
    const roles = { '/a': { front: 'cli:x', reviewer: 'r' }, '/b': { worker: 'w' }, '/cleared': {} };
    expect(rolesIn({ roles }, '/a')).toEqual({ front: 'cli:x', reviewer: 'r' });
    expect(rolesIn({ roles }, '/new')).toEqual({ front: 'cli:x' });
    expect([rolesIn({ roles }, '/b'), rolesIn({ roles }, '/cleared')]).toEqual([{ worker: 'w' }, {}]);
    expect(rolesIn({ roles: { ...roles, '/c': { front: 'cli:y' } } }, '/new')).toEqual({});
    expect(rolesIn({ roles: {} }, '/new')).toEqual({});
  });

  it('runs every feature until its word is turned off, and keeps each word alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-off-')), path = join(dir, 'config.json');
    // No file, and a file written before the list existed: every feature is on.
    expect(await Promise.all(FEATURES.map((f) => featureOff(f, join(dir, 'never-written.json'))))).toEqual([false, false, false]);
    await writeFile(path, JSON.stringify({ review: 'off', relay: { url: 'https://relay.example.com', id: 'mac' } }));
    expect(FEATURES.map((f) => featureOn({ off: [] }, f))).toEqual([true, true, true]);
    expect(await featuresSaid(path)).toBe('features · the phone link on · made files on · GitHub issue intake on · /settings phone|files|issues on|off');
    // Off is one word kept in the list, said with what it stops; the other features and settings stay as they were.
    expect(await featureSaid(['files', 'off'], path)).toEqual({ ok: true, value: 'made files off: a check keeps no files, and a chat line’s files are not measured · /settings files on brings it back' });
    expect((await featureSaid(['phone', 'off'], path))?.ok).toBe(true);
    const off = await readConfig(path);
    expect([off.off, off.review, off.relay.url]).toEqual([['files', 'phone'], 'off', 'https://relay.example.com']);
    expect([await featureOff('files', path), await featureOff('phone', path)]).toEqual([true, true]);
    // The phone's relay is not dialed while off, and what the file keeps of it is untouched.
    expect([relayOf(off).url, relayOf(off).id, relayOf({ ...off, off: [] }).url]).toEqual(['', 'mac', 'https://relay.example.com']);
    // Said twice it is kept once; bare, it says where it stands; on takes the word out again.
    expect((await featureSaid(['files', 'off'], path))?.ok).toBe(true);
    expect((await readConfig(path)).off).toEqual(['files', 'phone']);
    expect(await featureSaid(['files'], path)).toEqual({ ok: true, value: 'made files off · /settings files on|off' });
    expect(await featureSaid(['files', 'on'], path)).toEqual({ ok: true, value: 'made files on' });
    expect((await readConfig(path)).off).toEqual(['phone']);
    expect(await featuresSaid(path)).toContain('the phone link off · made files on');
    // A word that is no feature is some other setting's line; a feature with any other word after it is refused.
    expect(await featureSaid(['plan-chat', 'on'], path)).toBeNull();
    expect(await featureSaid([], path)).toBeNull();
    expect(await featureSaid(['files', 'maybe'], path)).toEqual({ ok: false, error: 'usage: /settings phone|files|issues on|off' });
    expect(await featureSaid(['files', 'off', 'now'], path)).toEqual({ ok: false, error: 'usage: /settings phone|files|issues on|off' });
    // A word an older build kept, `films`, is no feature now: its file still reads whole, and the word stays in it.
    await writeFile(path, JSON.stringify({ review: 'off', off: ['films', 'phone'] }));
    expect(await featuresSaid(path)).toBe('features · the phone link off · made files on · GitHub issue intake on · /settings phone|files|issues on|off');
    expect((await featureSaid(['phone', 'on'], path))?.ok).toBe(true);
    expect([(await readConfig(path)).off, (await readConfig(path)).review]).toEqual([['films'], 'off']);
    expect(await featureSaid(['films', 'off'], path)).toBeNull();
    expect(PHONE_OFF).toContain('/settings phone on');
    // The cockpit hands the daemon only a feature turned on or off: a bare word is still a search of the dialog.
    expect(['phone on', 'files  off', 'files', 'phone maybe', 'theme off', 'films off', 'files off now'].map(featureWord)).toEqual([true, true, false, false, false, false, false]);
  });

  // Security pass 2026-09-25: the file holds the browser's token and the relay's two, and was written 0644.
  it('is written for its owner alone, even over a file an older build left open', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-mode-'));
    const path = join(dir, 'config.json');
    // The second is a file Briefy could not read: it is set aside and a new one written, closed too.
    for (const before of ['{}', 'not json']) {
      await writeFile(path, before, { mode: 0o644 });
      expect((await writeConfig(path, { browser: { port: 4, token: 't', always: '' } })).ok).toBe(true);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });

  // A file that parses and is no object is as unreadable as one that does not parse: written over with the defaults,
  // whatever it held was gone. Each is kept under a name of its own, and said once.
  it('keeps a file it cannot read as settings under its own name, says so once, and never writes over an earlier one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-aside-'));
    const path = join(dir, 'config.json');
    const said: string[] = [];
    const stop = onConfigNote((line) => said.push(line));
    for (const before of ['[{"front":"x:y"}]', '"a word"', 'not json']) {
      await writeFile(path, before);
      expect((await writeConfig(path, { marks: 'symbols' })).ok).toBe(true);
      expect(await readConfig(path)).toMatchObject({ marks: 'symbols' });
    }
    stop();
    const kept = (await readdir(dir)).filter((name) => name !== 'config.json').sort();
    expect(kept).toHaveLength(3);
    expect(kept[0]).toBe('config.json.unreadable');
    expect((await Promise.all(kept.map((name) => readFile(join(dir, name), 'utf8')))).sort()).toEqual(['"a word"', '[{"front":"x:y"}]', 'not json']);
    expect(said).toHaveLength(3);
    expect(said[0]).toBe(`${path} could not be read as settings: it is kept as ${path}.unreadable, and a new file was written with the defaults`);
  });

  // Kept in one millisecond, or by two processes, each copy still gets a name of its own: a name is taken only by an empty
  // file made where none is (`free-name.ts`), never looked at first and then used.
  it('keeps every unreadable copy under a name of its own with the clock held still', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-still-'));
    const path = join(dir, 'config.json');
    const now = vi.spyOn(Date, 'now').mockReturnValue(1), stop = onConfigNote(() => undefined);
    /** A file Briefy cannot read, written over by a choice. */
    const over = async (before: string): Promise<boolean> => { await writeFile(path, before); return (await writeConfig(path, { marks: 'symbols' })).ok; };
    expect([await over('[1]'), await over('"two"'), await over('three')]).toEqual([true, true, true]);
    stop();
    now.mockRestore();
    const kept = (await readdir(dir)).filter((name) => name !== 'config.json').sort();
    expect(await Promise.all(kept.map(async (name) => [name, await readFile(join(dir, name), 'utf8')]))).toEqual([
      ['config.json.unreadable', '[1]'],
      ['config.json.unreadable.1', '"two"'],
      ['config.json.unreadable.1.2', 'three'],
    ]);
  });

  it('writes nothing over a file it cannot read and cannot set aside', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-stuck-')), 'config.json');
    await writeFile(path, '[1]');
    vi.mocked(rename).mockRejectedValueOnce(new Error('EPERM'));
    const refused = await writeConfig(path, { marks: 'symbols' });
    expect(!refused.ok && refused.error).toContain('so nothing was written over it');
    expect(await readFile(path, 'utf8')).toBe('[1]');
    // The name held for the copy is let go with the rename that failed.
    expect((await readdir(dirname(path))).filter((name) => name.startsWith('config.json.unreadable'))).toEqual([]);
  });

  it('answers from memory while the file is unchanged, and reads it again once it changed', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-held-')), 'config.json');
    await writeFile(path, JSON.stringify({ marks: 'symbols' }));
    const [, once] = await heldMarks(path);
    expect(await heldMarks(path)).toEqual(['symbols', once]);
    // A write through `writeConfig` reads the file to merge over it, and the memory then answers it with no read.
    expect((await writeConfig(path, { marks: 'dots' })).ok).toBe(true);
    const written = readsOf(path);
    expect(await heldMarks(path)).toEqual(['dots', written]);
    // Another process wrote the file: its stamp moved, so it is read once more.
    await writeFile(path, JSON.stringify({ marks: 'symbols', version: VERSION }));
    expect(await heldMarks(path)).toEqual(['symbols', written + 1]);
  });

  it('holds no write another process wrote over before it was stamped', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-race-')), 'config.json');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await fs.rename(from, to);
      await fs.writeFile(path, JSON.stringify({ marks: 'symbols' }));
    });
    expect((await writeConfig(path, { marks: 'dots' })).ok).toBe(true);
    // The file holds the other process's write, and so does the memory, on every call after.
    expect((await heldConfig(path)).marks).toBe('symbols');
    expect((await heldConfig(path)).marks).toBe('symbols');
  });

  it('holds no default it fell back on: a broken or missing file is read again next time', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-fall-')), 'config.json');
    expect((await heldMarks(path))[0]).toBe('dots');
    await writeFile(path, 'not json');
    const [, broken] = await heldMarks(path);
    expect(await heldMarks(path)).toEqual(['dots', broken + 1]);
    await writeFile(path, JSON.stringify({ marks: 'symbols' }));
    expect((await heldMarks(path))[0]).toBe('symbols');
  });

  // The write is held here half done while both kinds of read are asked.
  it('answers a read asked in the middle of a write with the whole file, once the write is done', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-turn-')), 'config.json');
    expect((await writeConfig(path, { repos: ['/kept'] })).ok).toBe(true);
    expect((await heldConfig(path)).repos).toEqual(['/kept']);
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const emptied = Promise.withResolvers<undefined>();
    const fill = Promise.withResolvers<undefined>();
    vi.mocked(writeFile).mockImplementationOnce(async (file, data, options) => {
      await fs.writeFile(file, '');
      emptied.resolve(undefined);
      await fill.promise;
      await fs.writeFile(file, data, options);
    });
    const write = writeConfig(path, { marks: 'symbols' });
    await emptied.promise;
    // Another process reading meanwhile still finds the whole file.
    expect(JSON.parse(await fs.readFile(path, 'utf8'))).toMatchObject({ repos: ['/kept'] });
    const before = readsOf(path);
    const asked = [readConfig(path), heldConfig(path)];
    // Neither opens the file while the write is out: the loop turns, the write still held, and none has.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readsOf(path)).toBe(before);
    fill.resolve(undefined);
    expect((await Promise.all(asked)).map((c) => [c.repos, c.marks])).toEqual([[['/kept'], 'symbols'], [['/kept'], 'symbols']]);
    expect((await write).ok).toBe(true);
  });

  it('keeps both of two writes made at once, and makes the second from what the first left', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-queue-')), 'config.json');
    const added = (repo: string): Promise<unknown> => writeConfig(path, (now) => ({ repos: [...now.repos, repo] }));
    await Promise.all([added('/a'), writeConfig(path, { marks: 'symbols' }), added('/b')]);
    expect(await readConfig(path)).toMatchObject({ repos: ['/a', '/b'], marks: 'symbols' });
  });

  // Each step of the file's history is taken once: the file is rewritten with the version that says so, and a file at
  // this build's version is never written by a read.
  it('brings a file from before versions up to this build once, and writes nothing on a read after', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-steps-')), 'config.json');
    await writeFile(path, JSON.stringify({ repos: ['/a'], forgotten: ['/b'], browser: { ownAlways: true }, ownCalls: { '/a': 'off' }, front: 'ollama:qwen3:8b', aNewerField: 1 }, null, 2), { mode: 0o644 });
    const writes = (): number => vi.mocked(rename).mock.calls.filter(([, to]) => to === path).length;
    const before = writes();
    const read = await readConfig(path);
    expect([VERSION >= 4, read.version, read.archived, read.browser.always, read.roles]).toEqual([true, VERSION, ['/b'], 'own', { '/a': { front: 'ollama:qwen3:8b' } }]);
    // The file itself holds the new names and none of the old, with what no step names as it was, for its owner alone.
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ repos: ['/a'], archived: ['/b'], browser: { always: 'own' }, front: 'ollama:qwen3:8b', roles: { '/a': { front: 'ollama:qwen3:8b' } }, planChat: false, aNewerField: 1, version: VERSION });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(writes()).toBe(before + 1);
    expect([await readConfig(path), (await heldConfig(path)).version, (await heldConfig(path)).version]).toEqual([read, VERSION, VERSION]);
    expect(writes()).toBe(before + 1);
  });

  /** The file as another build left it, and what reading it says from here on. */
  const written = async (path: string, text: string): Promise<{ readonly said: string[]; readonly stop: () => void }> => {
    await writeFile(path, text);
    const said: string[] = [];
    return { said, stop: onConfigNote((line) => said.push(line)) };
  };

  it('reads a file a newer build wrote without rewriting it, says so once, and never writes its version down', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-ahead-')), 'config.json');
    // `forgotten` is a name a step of this build's would take away: no step runs on a file that has had them all.
    const text = JSON.stringify({ version: VERSION + 3, marks: 'symbols', forgotten: ['/b'], aNewerField: { x: 1 } });
    const { said, stop } = await written(path, text);
    expect([await readConfig(path), await heldConfig(path), await readConfig(path)].map((c) => [c.marks, c.version, c.archived])).toEqual(Array(3).fill(['symbols', VERSION + 3, []]));
    expect(await readFile(path, 'utf8')).toBe(text);
    expect(said).toEqual([`${path} was written by a newer Briefy (settings version ${String(VERSION + 3)}, this one reads ${String(VERSION)}): it is read for the settings this version knows and left as it is`]);
    // A setting changed here is kept in it, the newer build's version and fields standing.
    expect((await writeConfig(path, { marks: 'dots' })).ok).toBe(true);
    stop();
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: VERSION + 3, marks: 'dots', forgotten: ['/b'], aNewerField: { x: 1 } });
    expect(said).toHaveLength(1);
  });

  it('reads a file it could not rewrite as if it had been, says so once, and takes the steps again at the next read', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-stuck-steps-')), 'config.json');
    const text = JSON.stringify({ forgotten: ['/b'] });
    const { said, stop } = await written(path, text);
    vi.mocked(rename).mockRejectedValueOnce(new Error('EROFS')).mockRejectedValueOnce(new Error('EROFS'));
    expect([(await readConfig(path)).archived, (await readConfig(path)).archived]).toEqual([['/b'], ['/b']]);
    expect(await readFile(path, 'utf8')).toBe(text);
    expect(said).toEqual([`${path} could not be rewritten for this version of Briefy (EROFS): it is read as if it had been, and tried again when it is next read`]);
    expect((await readConfig(path)).archived).toEqual(['/b']);
    stop();
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ archived: ['/b'], planChat: false, version: VERSION });
  });

  it('writes back as it was a field this build cannot read', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-newer-')), 'config.json');
    await writeFile(path, JSON.stringify({ repos: ['/a'], aNewerField: { x: 1 }, review: true }));
    expect(unreadFields(await readConfig(path)).toSorted()).toEqual(['aNewerField', 'review']);
    expect((await writeConfig(path, { marks: 'symbols' })).ok).toBe(true);
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ repos: ['/a'], aNewerField: { x: 1 }, review: true, marks: 'symbols' });
  });

  it('writes nothing over a settings file it could not read', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-unread-')), 'config.json');
    await writeFile(path, JSON.stringify({ repos: ['/kept'] }));
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
    const r = await writeConfig(path, { marks: 'symbols' });
    expect(r).toEqual({ ok: false, error: `${path} could not be read (EIO: i/o error), so nothing was written over it` });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ repos: ['/kept'] });
  });

  it('writes nothing where the change is none', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-none-')), 'config.json');
    await writeFile(path, 'not json');
    expect((await writeConfig(path, () => null)).ok).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('not json');
  });
});

// How full-auto sends finished work to GitHub is asked once per repo, and `/github` changes it.
describe('/github: how full-auto sends finished work to GitHub, by folder', () => {
  it('says it is not chosen, keeps a word for its folder alone, and refuses a word it does not know', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-github-')), 'config.json');
    const door = publishingDoor('/a', path), other = publishingDoor('/b', path);
    expect(await githubSaid(door, [])).toEqual({ ok: true, value: 'github: not chosen — asked before the first push · /github pr|merge|local|ask' });
    expect(await githubSaid(door, ['merge'])).toEqual({ ok: true, value: `github merge: ${PUBLISHING_SAID.merge}` });
    expect([await door.now(), await other.now()]).toEqual(['merge', null]);
    expect(await githubSaid(door, ['always'])).toEqual({ ok: false, error: 'no such word: always · /github pr|merge|local|ask' });
    expect(await door.now()).toBe('merge');
    // 2026-12-12: `ask` takes the word back, the settings row's way to the default; the other folder's word stays.
    await githubSaid(other, ['local']);
    expect((await githubSaid(door, ['ask'])).ok).toBe(true);
    expect([await door.now(), await other.now()]).toEqual([null, 'local']);
  });
});
