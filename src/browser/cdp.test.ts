// A Chrome of ours is spoken to over its pipe (security pass, 2026-09-25): the port the own Chrome used to open on
// loopback let any process of the user's — a jailed worker too — drive it, signed in, with no token. A real Chrome,
// launched the way the daemon launches its own, on a throwaway profile; skipped on a machine with none.
import { afterEach, describe, expect } from 'vitest';
import { exited, launchCdp, retirePort, text, until, type Launched } from './cdp.js';
import { spawn } from 'node:child_process';
import { ownChrome, playwrightBuilds, systemChromes } from './chrome-find.js';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { onHost } from '../workers/jail-fixture.js';
import { chromeStarted } from '../evals/chrome-start.js';
import { write } from '../evals/kit.js';

/** The installer's build before a browser of the person's: the test never starts their everyday browser's binary. */
const binary = [...ownChrome(), ...(await playwrightBuilds()), ...systemChromes()][0] ?? '';
const PORT_FILE = 'DevToolsActivePort';
const WAIT_MS = 10_000;
const TEST_MS = 60_000;

const made: string[] = [];
const profile = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'cdp-pipe-'));
  made.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});
/** Launched headless on the profile, as the own Chrome is, or the test fails with why not. */
const launched = async (dir: string): Promise<Launched> => {
  const up = await chromeStarted(() => launchCdp(binary, dir, { headless: true, args: [] }), write);
  if (!up.ok) throw new Error(up.error);
  return up.value;
};
/** The pipe closed, as when its daemon dies, and the browser waited for. */
const closed = async (l: Launched): Promise<void> => {
  l.cdp.close();
  if (l.child !== null) await exited(l.child);
};

describe.skipIf(binary === '')('a Chrome of ours', () => {
  onHost('answers on its pipe, opens no port, and quits by itself when the pipe closes — as when its daemon dies', async () => {
    const dir = await profile();
    const up = await launched(dir);
    expect(text((await up.cdp.call('Browser.getVersion'))['product'])).not.toBe('');
    expect(existsSync(join(dir, PORT_FILE))).toBe(false);
    await closed(up);
    expect(up.child?.exitCode).toBe(0);
  }, TEST_MS);

  // What the own Chrome's source does before its first launch (`backend-chrome.ts`): a leftover holds the profile — a
  // launch beside it only hands its command line over and exits — and its port is the door this pass shuts.
  onHost('closes a Chrome an earlier daemon left on the profile with a port, and a launch then takes the profile', async () => {
    const dir = await profile();
    const left = spawn(binary, ['--headless=new', `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
    expect(await until(() => (existsSync(join(dir, PORT_FILE)) ? true : null), WAIT_MS)).toBe(true);
    await retirePort(dir);
    await exited(left);
    expect(left.exitCode).toBe(0);
    expect(existsSync(join(dir, PORT_FILE))).toBe(false);
    await closed(await launched(dir));
  }, TEST_MS);
});
