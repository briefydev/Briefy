import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { launcherOf, layoutOf, type Layout } from '../core/versions.js';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { installed, releaseKey, releaseOf, sayingVersion, sha256Of, type ReleaseKey } from '../harness/release-fixture.js';
import { latestRelease, newestRelease } from '../core/latest-release.js';
import { linked, updateTo } from './self-update.js';

/** A release of `version` signed by `key`, read back as an install reads it. */
const release = async (version: string, key: ReleaseKey, o: { readonly says?: string; readonly sha256?: string; readonly gzipped?: true; readonly first?: string } = {}) => {
  const r = await releaseOf({ version, binary: await sayingVersion(o.says ?? version), key, ...(o.sha256 === undefined ? {} : { sha256: o.sha256 }), ...(o.gzipped === undefined ? {} : { gzipped: o.gzipped }), ...(o.first === undefined ? {} : { first: o.first }) });
  const base = `${r.url}/`;
  const latest = await latestRelease({ base, key: key.pub });
  if (!latest.ok) throw new Error(latest.error);
  return { base, dir: r.dir, latest: latest.value };
};

/** An install of 0.1.0, and a signed release of 0.2.0 for it. */
const upgradable = async (): Promise<{ readonly layout: Layout; readonly r: Awaited<ReturnType<typeof release>> }> => {
  const key = await releaseKey();
  return { layout: await installed('0.1.0'), r: await release('0.2.0', key) };
};

describe('an install updates itself, as agent CLIs do (2026-10-13)', () => {
  it('fetches, checks and links the newer version, and the next start goes through the link to it', async () => {
    const { layout, r } = await upgradable();
    const done = await updateTo({ layout, current: '0.1.0', latest: r.latest, base: r.base });
    expect(done).toEqual({ ok: true, value: { from: '0.1.0', to: '0.2.0' } });
    expect(readlinkSync(layout.link)).toBe(join(layout.versions, '0.2.0', 'briefy'));
    expect(linked(layout)).toBe('0.2.0');
    // The old copy, still running, starts its successor through the link: the new one.
    expect(launcherOf(join(layout.versions, '0.1.0', 'briefy'), layout)).toBe(layout.link);
    expect(await updateTo({ layout, current: '0.2.0', latest: r.latest, base: r.base })).toEqual({ ok: true, value: { current: '0.2.0' } });
  });

  onHost('fetches the gzipped copy where the release has one, on from what an ended process left, and says how much has come', async () => {
    const [key, layout] = [await releaseKey(), await installed('0.1.0')];
    const r = await release('0.2.0', key, { gzipped: true });
    const asset = Object.values(r.latest.files)[0];
    // Only the gzipped copy is there to fetch.
    rmSync(join(r.dir, asset?.url ?? ''));
    const gone = spawnSync('true').pid;
    writeFileSync(join(layout.versions, `.0.2.0.${String(gone)}.download.partial`), readFileSync(join(r.dir, asset?.gz ?? '')).subarray(0, 10));
    const percents: number[] = [];
    const done = await updateTo({ layout, current: '0.1.0', latest: r.latest, base: r.base, percent: (p) => percents.push(p) });
    expect(done).toEqual({ ok: true, value: { from: '0.1.0', to: '0.2.0' } });
    expect([sha256Of(join(layout.versions, '0.2.0', 'briefy')), percents.at(-1)]).toEqual([asset?.sha256, 100]);
    expect(readdirSync(layout.versions).sort()).toEqual(['0.1.0', '0.2.0']);
  });

  it('fetches from the backup where the first place has not got the file, gzipped or not', async () => {
    const key = await releaseKey();
    for (const copy of [{}, { gzipped: true }] as const) {
      const layout = await installed('0.1.0');
      const r = await release('0.2.0', key, { ...copy, first: 'file:///no-release-here' });
      expect(await updateTo({ layout, current: '0.1.0', latest: r.latest, base: r.base })).toEqual({ ok: true, value: { from: '0.1.0', to: '0.2.0' } });
    }
  });

  it('keeps the newest three and the one linked', async () => {
    const key = await releaseKey();
    const layout = await installed('0.1.0');
    let current = '0.1.0';
    for (const v of ['0.2.0', '0.3.0', '0.4.0']) {
      const r = await release(v, key);
      expect((await updateTo({ layout, current, latest: r.latest, base: r.base })).ok).toBe(true);
      current = v;
    }
    expect(readdirSync(layout.versions).sort()).toEqual(['0.2.0', '0.3.0', '0.4.0']);
  });

  it('refuses a release its key did not sign', async () => {
    const r = await releaseOf({ version: '0.2.0', binary: await sayingVersion('0.2.0'), key: await releaseKey() });
    const latest = await latestRelease({ base: `${r.url}/`, key: (await releaseKey()).pub });
    expect(latest.ok ? 'believed' : latest.error).toContain('is not signed by Briefy\'s release key');
    expect((await latestRelease({ base: `${r.url}/` })).ok).toBe(false);
  });

  it('takes the newest where it is published from, whatever older copy the site still hands out, and only where it was asked', async () => {
    const key = await releaseKey(), of = async (version: string): Promise<string> => (await releaseOf({ version, binary: await sayingVersion(version), key })).url;
    const [served, published] = [await of('0.4.0'), await of('0.5.0')], fetched = vi.spyOn(globalThis, 'fetch');
    const from = (folder: string): number => fetched.mock.calls.filter(([url]) => typeof url === 'string' && url.startsWith(folder)).length;
    const o = { base: `${served}/`, source: `${published}/`, key: key.pub };
    expect(await newestRelease(o)).toMatchObject({ ok: true, value: { version: '0.5.0', doubt: '' } });
    expect([from(served), from(published)]).toEqual([0, 2]);
    // An older release made the newest again is the newest.
    expect(await newestRelease({ ...o, base: o.source, source: o.base })).toMatchObject({ ok: true, value: { version: '0.4.0', doubt: '' } });
    fetched.mockClear();
    expect(await latestRelease(o)).toMatchObject({ ok: true, value: { version: '0.4.0' } });
    expect([from(served), from(published)]).toEqual([2, 0]);
    fetched.mockRestore();
  });

  it('says what the site names and from when, where the place it is published from cannot be read or is not signed', async () => {
    const key = await releaseKey(), r = await releaseOf({ version: '0.4.0', binary: await sayingVersion('0.4.0'), key });
    const other = await releaseOf({ version: '0.9.0', binary: await sayingVersion('0.9.0'), key: await releaseKey() });
    for (const source of ['file:///no-release-here/', `${other.url}/`]) {
      const real = globalThis.fetch, at = 'Thu, 24 Dec 2026 03:21:42 GMT';
      const site = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (typeof url !== 'string' || !url.startsWith('https://site.test/')) return real(url, init);
        return new Response(await (await real(url.replace('https://site.test/', `${r.url}/`), init)).arrayBuffer(), { headers: { 'last-modified': at } });
      });
      const newest = await newestRelease({ base: 'https://site.test/', source, key: key.pub });
      site.mockRestore();
      expect(newest).toMatchObject({ ok: true, value: { version: '0.4.0', doubt: `site.test names 0.4.0, from ${at}, and its answer can be ten minutes old; GitHub, where it is published, could not be read, so a newer release may be out` } });
    }
    // Another release's folder is all there is of it.
    expect(await newestRelease({ base: `${r.url}/`, key: key.pub })).toMatchObject({ ok: true, value: { version: '0.4.0', doubt: '' } });
  });

  it('believes a release any key it carries signed, the backup as the release key, and no third key', async () => {
    const [key, backup, third] = [await releaseKey(), await releaseKey(), await releaseKey()];
    /** What a binary carrying the release key and its backup reads of a release `signer` signed. */
    const read = async (signer: ReleaseKey): Promise<string> => {
      const signed = await releaseOf({ version: '0.2.0', binary: await sayingVersion('0.2.0'), key: signer });
      const latest = await latestRelease({ base: `${signed.url}/`, key: [key.pub, backup.pub] });
      return latest.ok ? `believed ${latest.value.version}` : latest.error;
    };
    expect([await read(key), await read(backup)]).toEqual(['believed 0.2.0', 'believed 0.2.0']);
    expect(await read(third)).toContain('is not signed by Briefy\'s release key: nothing installed');
  });

  it('installs nothing when the binary is not the signed one, or does not say its version', async () => {
    const key = await releaseKey();
    const layout = await installed('0.1.0');
    const wrongSum = await release('0.2.0', key, { sha256: '0'.repeat(64) });
    const sum = await updateTo({ layout, current: '0.1.0', latest: wrongSum.latest, base: wrongSum.base });
    expect(sum.ok ? 'installed' : sum.error).toContain('not the signed');
    const wrongWord = await release('0.3.0', key, { says: '0.0.1' });
    const word = await updateTo({ layout, current: '0.1.0', latest: wrongWord.latest, base: wrongWord.base });
    expect(word.ok ? 'installed' : word.error).toContain('says 0.0.1 to --version');
    expect([linked(layout), readdirSync(layout.versions)]).toEqual(['0.1.0', ['0.1.0']]);
  });

  it('links a copy already in the version’s folder only when it is the signed one, and replaces any other', async () => {
    const { layout, r } = await upgradable();
    const home = join(layout.versions, '0.2.0');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'briefy'), 'left by a fetch a crash cut short, or changed since');
    // With no release to fetch from, the copy that is there is not taken on its name: the link stays where it was.
    const offline = await updateTo({ layout, current: '0.1.0', latest: r.latest, base: 'file:///no-release-here/' });
    expect([offline.ok ? 'installed' : offline.error, linked(layout)]).toEqual([expect.stringContaining('did not download'), '0.1.0']);
    // With the release there, the signed binary takes its place, and the other is set aside for the sweep.
    expect((await updateTo({ layout, current: '0.1.0', latest: r.latest, base: r.base })).ok).toBe(true);
    expect([sha256Of(join(home, 'briefy')), linked(layout)]).toEqual([Object.values(r.latest.files)[0]?.sha256, '0.2.0']);
    expect(readdirSync(layout.versions).filter((name) => name.endsWith('.unsigned.partial'))).toHaveLength(1);
    // The signed copy, once there, is taken as it is: no second fetch.
    expect((await updateTo({ layout, current: '0.1.0', latest: r.latest, base: 'file:///no-release-here/' })).ok).toBe(true);
  });

  it('never replaces a file on the PATH that is not its link', async () => {
    const { layout, r } = await upgradable();
    const plain = layoutOf({ BRIEFY_DATA_DIR: join(layout.versions, '..'), BRIEFY_BIN_DIR: join(await tempDir(), 'bin') });
    mkdirSync(join(plain.link, '..'), { recursive: true });
    writeFileSync(plain.link, 'a file of yours');
    const done = await updateTo({ layout: plain, current: '0.1.0', latest: r.latest, base: r.base });
    expect(done.ok ? 'replaced' : done.error).toContain('is a file, not the install\'s link');
    expect(existsSync(plain.link) && readdirSync(join(plain.link, '..'))).toEqual(['briefy']);
  });

  it('is no install where the running copy is not one of its versions: a checkout, an npm install', async () => {
    const layout = await installed('0.1.0');
    expect(launcherOf('/usr/local/lib/node_modules/@briefydev/darwin-arm64/bin/briefy', layout)).toBe('/usr/local/lib/node_modules/@briefydev/darwin-arm64/bin/briefy');
  });
});
