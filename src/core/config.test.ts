import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubSaid, publishingDoor, PUBLISHING_SAID } from './config.js';
import { featureOff, featureOn, featureSaid, featuresSaid, heldConfig, ownCallsInWorkers, ownCallsKept, ownCallsOr, rolesIn, PHONE_OFF, readConfig, relayOf, writeConfig } from './config.js';
import { featureWord, FEATURES } from './features.js';
import { KEYS } from '../providers/keys.js';
import { isPlanChat } from '../providers/logins.js';

// Every read is the real one; the spy only counts which files were read. `chmod` is the last step of a write, so a
// test can land another process's write just after Briefy's; `writeFile` is its middle, so a test can hold it there.
vi.mock('node:fs/promises', async (real: () => Promise<typeof import('node:fs/promises')>) => {
  const fs = await real();
  return { ...fs, readFile: vi.fn(fs.readFile), chmod: vi.fn(fs.chmod), writeFile: vi.fn(fs.writeFile) };
});
const readsOf = (path: string): number => vi.mocked(readFile).mock.calls.filter(([file]) => file === path).length;
/** The marks the memory answers for this file, and how many times the file has been read once it answered. */
const heldMarks = async (path: string): Promise<readonly [string, number]> => [(await heldConfig(path)).marks, readsOf(path)];

describe('config', () => {
  it('reads an absent or broken file as "not chosen" and round-trips a choice', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-')), 'config.json');
    const defaults = { nativeCodex: { enabled: false, stopAt: null, noticeReset: 0, noticeChoice: '', ordinaryAllowed: null, spendStopped: false }, front: null, policy: 'balanced', pin: '', pins: {}, roles: {}, review: 'on', tests: 'off', suggest: 'sure', theme: 'clay', repos: [], archived: [], fullAuto: [], dials: {}, efforts: {}, workerModels: {}, ownCalls: {}, publishing: {}, fastMode: '', modelFallback: '', keepChat: '', prReviews: [], linearTeams: {}, marks: 'dots', slack: { folder: '', user: '', channel: '' }, schedules: [], sizes: {}, limits: {}, relay: { url: '', id: '', daemonToken: '', phoneToken: '', sealKey: '', pushTickets: [], activityTickets: [], activityEndedAt: 0, summaryAt: '', summarySent: 0 }, endpoints: [], keys: {}, keyLimits: {}, context: [], browser: { port: 0, token: '', always: '' }, eye: { local: false }, onboarding: { toured: '', tips: [] }, learn: { idle: false, decisions: false }, update: { check: true, auto: true, prices: true, latest: '', checkedAt: 0, snoozedUntil: 0, snoozes: 0, ran: '' }, whenOut: {}, scale: { egressThread: true, egressTokens: true, tunnels: null, pinLocal: true, releaseRooms: true, holderBundle: true, holderTolerant: true, rollingUpdate: true, weighFootprint: true, countFollowsMemory: false, subscriptions: true, keptCards: true }, off: [] };
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false });
    expect((await writeConfig(path, { front: 'x:y' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false, front: 'x:y' });
    // A patch merges over what is already there: choosing a model never forgets the policy (A6).
    expect((await writeConfig(path, { policy: 'plan-only' })).ok).toBe(true);
    expect(await readConfig(path)).toEqual({ ...defaults, planChat: false, front: 'x:y', policy: 'plan-only' });
    // The cockpit's dragged edges, by folder (T20): a field left out reads as absent, and a bad one costs only itself.
    expect((await writeConfig(path, { sizes: { '/a': { sidebar: 30, dock: 12 } } })).ok).toBe(true);
    expect((await readConfig(path)).sizes).toEqual({ '/a': { sidebar: 30, dock: 12 } });
  });

  it('round-trips the kept chat answer beside model fallback without losing old settings', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-chat-')), 'config.json');
    const saved = { front: 'openai-api:gpt-5.6-luna', modelFallback: 'wait', roles: { '/a': { reviewer: 'codex' } }, ownCalls: { '/a': 'off' } };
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

  // The no-key handoff's step 1 (the owner, 2026-10-24): Briefy's own calls in workers, by folder, through one reader.
  // On by default since the owner's decision 1 (2026-11-16); off stays only where a folder said it.
  it('reads Briefy’s own calls in workers on for every folder until one says off, and keeps that folder’s word alone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-cfg-own-')), path = join(dir, 'config.json');
    // A machine with no config file yet, and a file written before the key existed.
    expect(ownCallsInWorkers(await readConfig(join(dir, 'never-written.json')), '/a')).toBe(true);
    await writeFile(path, JSON.stringify({ repos: ['/a', '/b'], efforts: { '/a': 'high' } }));
    const before = await readConfig(path);
    expect(['/a', '/b', ''].map((f) => ownCallsInWorkers(before, f))).toEqual([true, true, true]);
    // An explicit off is kept as a word and stays off; every other folder keeps the default.
    expect((await writeConfig(path, ownCallsKept(before, '/a', 'off'))).ok).toBe(true);
    const off = await readConfig(path);
    expect(off.ownCalls).toEqual({ '/a': 'off' });
    expect([ownCallsInWorkers(off, '/a'), ownCallsInWorkers(off, '/b'), off.efforts['/a']]).toEqual([false, true, 'high']);
    // On said back is kept as a word too; a word this build does not know is the default.
    expect((await writeConfig(path, ownCallsKept(off, '/a', 'on'))).ok).toBe(true);
    expect((await readConfig(path)).ownCalls).toEqual({ '/a': 'on' });
    expect(ownCallsInWorkers(await readConfig(path), '/a')).toBe(true);
    expect(ownCallsInWorkers({ ownCalls: { '/a': 'yes' } }, '/a')).toBe(true);
    // Where no config is handed at all, the one fallback reads the same default; a word handed is kept.
    expect([ownCallsOr(undefined, '/a'), ownCallsOr(() => ({ ownCalls: { '/a': 'off' } }), '/a')]).toEqual([true, false]);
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
    expect(await featuresSaid(path)).toBe('features · PR films on · the phone link on · made files on · /settings films|phone|files on|off');
    // Off is one word kept in the list, said with what it stops; the other features and settings stay as they were.
    expect(await featureSaid(['films', 'off'], path)).toEqual({ ok: true, value: 'PR films off: pull requests open with no before/after video, and none is offered · /settings films on brings it back' });
    expect((await featureSaid(['phone', 'off'], path))?.ok).toBe(true);
    const off = await readConfig(path);
    expect([off.off, off.review, off.relay.url]).toEqual([['films', 'phone'], 'off', 'https://relay.example.com']);
    expect([await featureOff('films', path), await featureOff('phone', path), await featureOff('files', path)]).toEqual([true, true, false]);
    // The phone's relay is not dialed while off, and what the file keeps of it is untouched.
    expect([relayOf(off).url, relayOf(off).id, relayOf({ ...off, off: [] }).url]).toEqual(['', 'mac', 'https://relay.example.com']);
    // Said twice it is kept once; bare, it says where it stands; on takes the word out again.
    expect((await featureSaid(['films', 'off'], path))?.ok).toBe(true);
    expect((await readConfig(path)).off).toEqual(['films', 'phone']);
    expect(await featureSaid(['films'], path)).toEqual({ ok: true, value: 'PR films off · /settings films on|off' });
    expect(await featureSaid(['films', 'on'], path)).toEqual({ ok: true, value: 'PR films on' });
    expect((await readConfig(path)).off).toEqual(['phone']);
    expect(await featuresSaid(path)).toContain('PR films on · the phone link off · made files on');
    // A word that is no feature is some other setting's line; a feature with any other word after it is refused.
    expect(await featureSaid(['plan-chat', 'on'], path)).toBeNull();
    expect(await featureSaid([], path)).toBeNull();
    expect(await featureSaid(['films', 'maybe'], path)).toEqual({ ok: false, error: 'usage: /settings films|phone|files on|off' });
    expect(await featureSaid(['films', 'off', 'now'], path)).toEqual({ ok: false, error: 'usage: /settings films|phone|files on|off' });
    expect(PHONE_OFF).toContain('/settings phone on');
    // The cockpit hands the daemon only a feature turned on or off: a bare word is still a search of the dialog.
    expect(['films off', 'phone on', 'files  off', 'films', 'phone maybe', 'theme off', 'films off now'].map(featureWord)).toEqual([true, true, true, false, false, false, false]);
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
    await writeFile(path, JSON.stringify({ marks: 'symbols' }));
    expect(await heldMarks(path)).toEqual(['symbols', written + 1]);
  });

  it('holds no write another process wrote over before it was stamped', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-race-')), 'config.json');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(chmod).mockImplementationOnce(async (file, mode) => {
      await fs.chmod(file, mode);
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

  // 2026-11-27: a write fills the file in place, and a read between its emptying and its filling got the defaults — no
  // relay, no phone's ticket. The write is held here at that middle, the file empty, while both kinds of read are asked.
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

  it('writes nothing where the change is none', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-cfg-none-')), 'config.json');
    await writeFile(path, 'not json');
    expect((await writeConfig(path, () => null)).ok).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('not json');
  });
});

// The owner, 2026-12-11: how full-auto sends finished work to GitHub is asked once per repo, and `/github` changes it.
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
