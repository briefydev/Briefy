// The extension's side panel against a daemon in a process of its own, as a user has them: the built extension in a real
// browser, the native messaging host, the daemon's sockets, and an installed CLI, which is the one part stood in for.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { extensionId, registerHost } from '../clients/browser-host.js';
import { launchChrome } from '../evals/browser-fixture.js';
import { firstRun } from '../evals/browser-stand.js';
import { openPanel, type OpenPanel } from '../evals/panel-stand.js';
import { living } from '../pid.js';
import { STAND_IN_CHAT, standInCli, UNTIL_STOPPED } from '../providers/cli-program-fixture.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const DIST = process.env['BRIEFY_TEST_EXTENSION_DIST'];
if (DIST === undefined) throw new Error('src/test-extension.ts gives the extension build');
const EXTENSION = DIST;
const CLI = resolve('src/cli.ts');
/** A daemon's cold start and its stop, on a busy two-core runner. */
const SLOW = { timeout: 60_000, interval: 100 };
const CONNECTED = `document.body.dataset.link === 'connected'`;
const REPLIES = `[...document.querySelectorAll('.line.briefy')].map((line) => line.textContent)`;

/** A line typed in the panel and sent by its button. */
const send = async (panel: OpenPanel, line: string): Promise<void> => {
  await panel.read(`(() => { const field = document.querySelector('#input'); field.value = ${JSON.stringify(line)}; field.dispatchEvent(new Event('input')); document.querySelector('#send').click(); })()`);
};

onHost('the side panel pairs with a running daemon, streams a reply, stops a turn, and goes on after a restart', async () => {
  // Short: a socket's path has a limit.
  const home = mkdtempSync('/tmp/bp-'), dir = await tempDir(), repo = realpathSync(await tempRepo());
  const cli = standInCli(dir), log = join(home, 'test.log');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ roles: { [repo]: { front: STAND_IN_CHAT } }, update: { check: false, auto: false, prices: false } }));
  const env = { ...cli.env, PATH: `${cli.bin}:${process.env['PATH'] ?? ''}`, HOME: dir, TMPDIR: dir, BRIEFY_HOME: home };
  let output = '', daemon: ChildProcess | null = null;
  const start = (): void => {
    daemon = spawn(process.execPath, [CLI, 'daemon'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [daemon.stdout, daemon.stderr]) stream?.on('data', (text: Buffer) => { output += String(text); writeFileSync(log, output); });
  };
  const stop = async (): Promise<void> => {
    if (daemon?.exitCode !== null) return;
    const gone = once(daemon, 'exit');
    daemon.kill('SIGTERM');
    await gone;
  };
  const pids = (did: 'start' | 'command'): readonly number[] => cli.events().filter((e) => e.did === did).map((e) => e.pid);
  const listens = (times: number): Promise<void> => expect.poll(() => output.split('listening on ').length - 1, SLOW).toBe(times);
  const id = (await extensionId(EXTENSION)) ?? '';
  let chrome: Awaited<ReturnType<typeof launchChrome>> | null = null;
  try {
    start();
    await listens(1);
    chrome = await launchChrome(EXTENSION, () => undefined, { isolatedHost: true, prepare: async (profile) => {
      const wrote = await registerHost({ home, dirs: [join(profile, 'NativeMessagingHosts')], ids: [id] });
      if (!wrote.ok) throw new Error(wrote.error);
    } });
    if (!chrome.ok) throw new Error(chrome.error);
    await firstRun(chrome.value);
    const panel = await openPanel(chrome.value, { width: 400 });
    const until = (expression: string): Promise<void> => expect.poll(() => panel.read(expression), SLOW).toBe(true);
    await until(CONNECTED);
    await until(`document.querySelector('#model').checkVisibility() && document.querySelector('#model-name').textContent !== 'Choose a model'`);

    await send(panel, 'Say something in two pieces');
    await until(`${REPLIES}.some((text) => text.includes('First piece, second piece.'))`);

    await send(panel, `Please ${UNTIL_STOPPED}`);
    await until(`${REPLIES}.some((text) => text.includes('Working on it')) && document.querySelector('#stop').checkVisibility()`);
    const command = pids('command').at(-1) ?? 0;
    expect(living(command)).toBe(true);
    await panel.read(`document.querySelector('#stop').click()`);
    await expect.poll(() => living(command), SLOW).toBe(false);
    await until(`document.querySelector('#send').checkVisibility()`);
    expect(cli.events().filter((e) => e.did === 'stop')).toHaveLength(1);

    await stop();
    await until(`document.querySelector('#link').textContent === 'Reconnecting…'`);
    // No program the daemon started for the chat outlives it.
    await expect.poll(() => pids('start').some((pid) => living(pid)), SLOW).toBe(false);

    start();
    await listens(2);
    await until(CONNECTED);
    const before = Number(await panel.read(`${REPLIES}.length`));
    await send(panel, 'And once more');
    await until(`${REPLIES}.slice(${String(before)}).some((text) => text.includes('First piece, second piece.'))`);
  } catch (cause) {
    throw new Error(`${cause instanceof Error ? cause.message : String(cause)}\nthe stand-in did: ${JSON.stringify(cli.events())}\nthe daemon said:\n${readFileSync(log, 'utf8')}`, { cause });
  } finally {
    if (chrome?.ok === true) await chrome.value.close();
    await stop();
    rmSync(home, { recursive: true, force: true });
  }
}, 300_000);
