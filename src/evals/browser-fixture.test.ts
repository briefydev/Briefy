import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as discovery from '../browser/chrome-find.js';
import * as cdp from '../browser/cdp.js';
import * as host from '../clients/browser-host.js';
import * as installer from '../workers/browser.js';
import { ok } from '../core/result.js';
import { launchChrome, type LaunchOptions } from './browser-fixture.js';

const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const CHROMIUM = '/Applications/Chromium.app/Contents/MacOS/Chromium';
const TESTING = '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const BUILD = '/fixture/playwright/chromium-123/chrome';
const ID = 'fixture-extension';

beforeEach(() => {
  vi.spyOn(discovery, 'ownChrome').mockReturnValue([]);
  vi.spyOn(discovery, 'playwrightBuilds').mockResolvedValue([]);
  vi.spyOn(discovery, 'systemChromes').mockReturnValue([]);
  vi.spyOn(host, 'extensionId').mockResolvedValue(ID);
  vi.spyOn(installer, 'installerOf').mockImplementation(() => { throw new Error('unit tests must not install a browser'); });
  const wire: cdp.Cdp = {
    call: () => Promise.resolve({ targetInfos: [{ type: 'service_worker', url: `chrome-extension://${ID}/background.js` }] }),
    on: () => () => undefined, onClose: () => undefined, close: () => undefined,
  };
  vi.spyOn(cdp, 'launchCdp').mockResolvedValue(ok({ cdp: wire, child: null }));
});

afterEach(() => { vi.restoreAllMocks(); });

const selected = async (o: LaunchOptions = {}): Promise<string> => {
  const up = await launchChrome('/fixture/extension', () => undefined, o);
  if (!up.ok) throw new Error(up.error);
  try { return up.value.binary; }
  finally { await up.value.close(); }
};

describe('isolated native-host browser selection', () => {
  it.each(['darwin', 'linux', 'win32'])('isolates the temporary keychain only on macOS (%s)', async (platform) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    if (original === undefined) throw new Error('process.platform is missing');
    Object.defineProperty(process, 'platform', { ...original, value: platform });
    try {
      vi.mocked(discovery.playwrightBuilds).mockResolvedValue([BUILD]);
      await selected();
      expect(cdp.launchCdp).toHaveBeenCalledTimes(1);
      const args = vi.mocked(cdp.launchCdp).mock.calls[0]?.[2]?.args ?? [];
      expect(args.filter((arg) => arg === '--use-mock-keychain')).toHaveLength(platform === 'darwin' ? 1 : 0);
      expect(args).toContain('--load-extension=/fixture/extension');
    } finally { Object.defineProperty(process, 'platform', original); }
  });

  it.each([CHROMIUM, TESTING, '/usr/bin/chromium', '/usr/bin/chromium-browser'])('skips Brave and selects discovered %s before preparing a profile', async (binary) => {
    vi.mocked(discovery.systemChromes).mockReturnValue([BRAVE, binary]);
    const prepare = vi.fn(() => Promise.resolve());
    expect(await selected({ isolatedHost: true, prepare, args: ['--fixture-switch'] })).toBe(binary);
    const launched = vi.mocked(cdp.launchCdp).mock.calls;
    expect(launched).toHaveLength(1);
    expect(launched[0]?.[0]).toBe(binary);
    expect(launched[0]?.[1]).toEqual(expect.any(String));
    expect(launched[0]?.[2]?.args).toContain('--fixture-switch');
    expect(prepare).toHaveBeenCalledExactlyOnceWith(vi.mocked(cdp.launchCdp).mock.calls[0]?.[1]);
  });

  it('prefers the existing Playwright build over a system browser', async () => {
    vi.mocked(discovery.playwrightBuilds).mockResolvedValue([BUILD]);
    vi.mocked(discovery.systemChromes).mockReturnValue([BRAVE, CHROMIUM]);
    expect(await selected({ isolatedHost: true })).toBe(BUILD);
  });

  it.each([BRAVE, '/fixture/chromium-lookalike/Brave Browser'])('rejects explicit %s without launch, registration, or installation', async (binary) => {
    vi.mocked(discovery.ownChrome).mockReturnValue([binary]);
    vi.mocked(discovery.playwrightBuilds).mockResolvedValue([BUILD]);
    const install = vi.mocked(installer.installerOf);
    const prepare = vi.fn(() => Promise.resolve());
    const up = await launchChrome('/fixture/extension', () => undefined, { isolatedHost: true, prepare });
    expect(up.ok).toBe(false);
    if (up.ok) throw new Error('an incompatible browser was launched');
    expect(up.error).toContain(`BRIEFY_CHROME=${binary}`);
    expect(up.error).toContain('unset BRIEFY_CHROME');
    expect(cdp.launchCdp).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it('preserves an explicit symlink to a discovered build', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-browser-choice-'));
    const binary = join(dir, 'chrome'), alias = join(dir, 'chosen-browser');
    try {
      await writeFile(binary, 'fixture');
      await symlink(binary, alias);
      vi.mocked(discovery.ownChrome).mockReturnValue([alias]);
      vi.mocked(discovery.playwrightBuilds).mockResolvedValue([binary]);
      expect(await selected({ isolatedHost: true })).toBe(alias);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('keeps Brave available to callers without isolated host registration', async () => {
    vi.mocked(discovery.systemChromes).mockReturnValue([BRAVE]);
    expect(await selected()).toBe(BRAVE);
  });
});
