// `briefy --host` (`host.ts`) against a fake `ssh` on the PATH: the folder the link lives in, the options every ssh of
// it runs with, the one JSON line `briefy socket` answers, each way it can fail said in a sentence, the link made
// again without asking, and the folder gone when the client leaves. The real ssh is proven by hand against a
// throwaway sshd (tasks file, 2026-10-02); this holds the shape of what Briefy asks of it.
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { encode } from './core/rpc.js';
import { runningVersion } from './harness/install.js';
import { STOPPED_ON_PURPOSE } from './core/stop-mark.js';
import { hostFits, openHost, targetProblem } from './host.js';
import { insideJail } from './workers/jail-fixture.js';
import { turnsFolder } from './workers/jail-turn.js';

/** Records each call, links `-O forward`'s two ends as a forward would, answers the probe from FAKE_* — or fails as
 *  ssh fails: its reason in the `-E` log, exit 255. */
const FAKE = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
[ -n "$MODEL_API_KEY" ] && echo "secret seen" >> "$FAKE_LOG"
[ -n "$SSH_AUTH_SOCK" ] && echo "agent seen" >> "$FAKE_LOG"
op=""; fwd=""; elog=""
while [ $# -gt 0 ]; do
  case "$1" in
    -O) op="$2"; shift 2;;
    -L) fwd="$2"; shift 2;;
    -E) elog="$2"; shift 2;;
    -o) shift 2;;
    --) break;;
    *) shift;;
  esac
done
case "$op" in
  exit) echo "master told to exit" >> "$FAKE_LOG"; exit 0;;
  forward) ln -sf "\${fwd#*:}" "\${fwd%%:*}"; exit 0;;
esac
case "$*" in *--knock*) [ -n "$FAKE_STOPPED" ] && { echo "Briefy was stopped on purpose" >&2; exit 1; };; esac
if [ -n "$FAKE_FAIL" ]; then echo "$FAKE_FAIL" >> "$elog"; exit 255; fi
[ -n "$FAKE_EXIT" ] && exit "$FAKE_EXIT"
printf 'motd from a chatty rc file\\n{"socket":"%s","version":"%s","home":"/home/far","note":""}\\n' "$FAKE_FAR" "$FAKE_VERSION"
`;

const scratch = mkdtempSync(join(tmpdir(), 'bh-'));
const far = join(scratch, 'far.sock');
const log = join(scratch, 'ssh.calls');
const saved = { ...process.env };
let daemon: Server | null = null;

/** The far daemon's stand-in: every request id it reads is answered, so `status` proves the link. */
const serveFar = (): Promise<Server> =>
  new Promise((resolve) => {
    const server = createServer((socket) => {
      socket.on('data', (chunk) => {
        for (const id of String(chunk).matchAll(/"id":(\d+)/gu)) socket.write(encode({ id: Number(id[1]), result: {} }));
      });
    });
    server.listen(far, () => {
      resolve(server);
    });
  });

const calls = (): string => (existsSync(log) ? readFileSync(log, 'utf8') : '');
const linkDirs = (): readonly string[] => [tmpdir(), turnsFolder()].flatMap((dir) => (existsSync(dir) ? readdirSync(dir) : [])).filter((d) => d.startsWith('briefy-host-') || d.startsWith(`${String(process.pid)}-`));

beforeAll(async () => {
  if (insideJail()) return;
  writeFileSync(join(scratch, 'ssh'), FAKE);
  chmodSync(join(scratch, 'ssh'), 0o755);
  daemon = await serveFar();
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(log, { force: true });
});
afterAll(() => {
  daemon?.close();
  rmSync(scratch, { recursive: true, force: true });
});

const fake = (o: Readonly<Record<string, string>> = {}): void => {
  process.env = { ...saved, PATH: `${scratch}:${saved['PATH'] ?? ''}`, FAKE_LOG: log, FAKE_FAR: far, FAKE_VERSION: runningVersion() ?? '', MODEL_API_KEY: 'sk-never-sent', SSH_AUTH_SOCK: '/tmp/agent.sock', ...o };
};

/** The link to `target` through the fake, made. */
const linked = async (target: string): Promise<Extract<Awaited<ReturnType<typeof openHost>>, { ok: true }>['value']> => {
  fake();
  const host = await openHost(target);
  if (!host.ok) throw new Error(host.error);
  return host.value;
};

describe.skipIf(insideJail())('briefy --host', () => {
  it('links the far daemon through an owner-only folder, with ssh told how, and leaves nothing behind', async () => {
    const host = await linked('dev@box');
    const said = calls();
    const forward = /-L (\S+):(\S+)/u.exec(said);
    const here = forward?.[1] ?? '';
    expect(forward?.[2]).toBe(far);
    expect(statSync(dirname(here)).mode & 0o777).toBe(0o700);
    for (const option of ['ControlMaster=auto', 'ControlPersist=60', 'StreamLocalBindMask=0177', 'StreamLocalBindUnlink=yes', 'ExitOnForwardFailure=yes', '-- dev@box']) expect(said).toContain(option);
    expect(said).not.toContain('BatchMode');
    expect(said).not.toContain('secret seen');
    expect(said).toContain('agent seen');
    expect(host.told.home).toBe('/home/far');
    const client = await host.connect();
    expect(client.ok).toBe(true);
    if (client.ok) client.value.close();
    host.close();
    expect(calls()).toContain('master told to exit');
    expect(existsSync(dirname(here))).toBe(false);
  });

  it('makes the link again without asking anything, and says why when it cannot', async () => {
    const host = await linked('box');
    rmSync(log, { force: true });
    const back = await host.again();
    expect(back.ok).toBe(true);
    if (back.ok) back.value.close();
    daemon?.close();
    process.env['FAKE_FAIL'] = 'ssh: connect to host box port 22: Connection refused';
    const down = await host.again();
    expect(down.ok ? '' : down.error).toBe('the link to box is down: connect to host box port 22: Connection refused — reconnecting');
    expect(calls()).toContain('BatchMode=yes');
    host.close();
    daemon = await serveFar();
  });

  // The first-time walk (2026-11-28): a window open over ssh started the daemon again that `briefy stop` had just
  // stopped there — its every knock ran `briefy socket`, which starts one where none answers.
  it('knocks without starting a daemon stopped on purpose there, and asks for a start only when the window says now', async () => {
    const host = await linked('box');
    daemon?.close();
    process.env['FAKE_STOPPED'] = '1';
    rmSync(log, { force: true });
    const knocked = await host.again();
    expect([knocked.ok ? '' : knocked.error, calls().includes('briefy socket --knock')]).toEqual([STOPPED_ON_PURPOSE, true]);
    rmSync(log, { force: true });
    const asked = await host.again({ start: 'now' });
    expect([asked.ok ? '' : asked.error.slice(0, 'the link to box is up'.length), calls().includes('--knock')]).toEqual(['the link to box is up', false]);
    host.close();
    daemon = await serveFar();
  });

  it.each([
    [{ FAKE_FAIL: 'dev@box: Permission denied (publickey).' }, 'dev@box: Permission denied (publickey).'],
    [{ FAKE_EXIT: '127' }, 'briefy is not installed on box (not on the PATH ssh gets there, nor in ~/.local/bin)'],
    [{ FAKE_EXIT: '2' }, 'the briefy on box is older than this one and has no `briefy socket`'],
    [{ FAKE_VERSION: '9.9.9' }, `box runs briefy 9.9.9 and this is ${runningVersion() ?? ''}`],
  ])('says in a sentence why it could not link (%o), and leaves no folder', async (env, sentence) => {
    fake(env);
    const before = new Set(linkDirs());
    const host = await openHost('box');
    expect(host.ok ? '' : host.error).toContain(sentence);
    expect(linkDirs().filter((d) => !before.has(d))).toEqual([]);
    expect(calls()).toContain('master told to exit');
  });

  it('runs a program and the editor there with this terminal, every word quoted', async () => {
    const host = await linked('box');
    const edit = host.there.edit(['+12', "/srv/it's here.ts"]);
    expect(edit.command).toBe('ssh');
    const [dashes, machine, line] = edit.args.slice(-3);
    expect([dashes, machine]).toEqual(['--', 'box']);
    expect(line?.startsWith(`'sh' '-c' 'if command -v infocmp`)).toBe(true);
    expect(line).toContain('TERM=xterm-256color');
    expect(line?.endsWith(`exec $e "$@"' 'sh' '+12' '/srv/it'\\''s here.ts'`)).toBe(true);
    expect(edit.args).toContain('-t');
    expect(host.there.run({ command: 'vendor-cli', args: ['/login'] }).args.at(-1)?.endsWith(`exec "$@"' 'sh' 'vendor-cli' '/login'`)).toBe(true);
    host.close();
  });

  it('has its sockets in Briefy’s own temp folder only where ssh can make both there', () => {
    // 100 bytes at most: `/ssh` and the 17 characters ssh adds are the longer of the two.
    expect([78, 79, 80].map((bytes) => hostFits(`/${'d'.repeat(bytes - 1)}`))).toEqual([true, true, false]);
  });

  it.each(['', '-oProxyCommand=sh', 'two words', 'tab\there'])('refuses %j as a machine before ssh is run', (target) => {
    expect(targetProblem(target)).toContain('is not a machine ssh can reach');
  });

  it.each(['box', 'dev@box.example', 'dev@[::1]', 'ssh://dev@box:2222'])('takes %s as a machine', (target) => {
    expect(targetProblem(target)).toBe('');
  });
});
