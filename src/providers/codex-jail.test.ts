// The chat's Codex, whole, in Briefy's sandbox: a stand-in app-server started the way the chat starts its own, asked
// what it can reach from there.
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { askingPermits } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import { toolCtx } from '../tools/fixture.js';
import { fixtureRepo } from '../workers/fixture.js';
import { insideJail, sandboxBuilt } from '../workers/jail-fixture.js';
import * as boundary from '../workers/jail.js';
import { ok } from '../core/result.js';
import { releaseServer, warmServer } from './codex-app.js';
import { codexJail } from './codex-jail.js';
import { serveTools } from './mcp-http.js';

/** An app-server that answers the handshake, and `probe`: a file written, a file read, a folder removed, a port reached,
 *  a name of its environment, each answered with what happened. */
const STAND = `#!${process.execPath}
const fs = require('node:fs'), net = require('node:net');
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const tried = (f) => { try { f(); return 'ok'; } catch (e) { return e.code || String(e); } };
const reach = (port) => new Promise((done) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); done('ok'); }); s.on('error', (e) => done(e.code)); });
let buf = '';
process.stdin.on('data', async (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.method === 'initialize') out({ id: m.id, result: {} });
    else if (m.method === 'probe') {
      const p = m.params;
      out({ id: m.id, result: { env: process.env[p.env] ?? null, home: process.env.CODEX_HOME ?? null, wrote: p.write.map((f) => tried(() => fs.writeFileSync(f, 'x'))), read: p.read.map((f) => tried(() => fs.readFileSync(f))), removed: tried(() => fs.rmSync(p.remove, { recursive: true })), reached: await reach(p.port) } });
    }
  }
});
`;

/** Whether this machine's sandbox is bubblewrap, where the chat's Codex runs as the person by design, saying why. */
const onBwrap = ((here) => here.ok && here.value === 'bwrap')(boundary.detectJailBackend());

describe('the chat’s Codex in Briefy’s sandbox', () => {
  it.skipIf(insideJail() || !sandboxBuilt() || onBwrap)('starts in the jail with its own home and a worker’s environment: past its folder unwritten, its bridge reached, the daemon’s key unseen', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n' }, 'base');
    const ctx = { ...toolCtx(dir), ask: () => Promise.resolve('n') };
    const own = createOwnDoor({ permits: askingPermits, context: () => ctx });
    // Installed as Codex's own installer does: the program in a dot-folder of your home, which the jail hides, under a
    // `current` link to its release, and a link to that on your PATH.
    const installed = join(homedir(), `.briefy-codex-pkg-${String(process.pid)}`);
    const program = join(installed, 'release', 'bin', 'codex');
    await mkdir(dirname(program), { recursive: true });
    await writeFile(program, STAND);
    await chmod(program, 0o755);
    await symlink('release', join(installed, 'current'));
    const bin = join(await mkdtemp(join(tmpdir(), 'briefy-codex-jail-')), 'codex');
    await symlink(join(installed, 'current', 'bin', 'codex'), bin);
    const bridge = await serveTools([], () => Promise.reject(new Error('no tool here')));
    const past = join(homedir(), `.briefy-codex-jail-${String(process.pid)}`);
    // Another bridge's token, beside its own: Briefy's home is hidden but for the one file it is given.
    const other = join(paths.home, 'mcp', `other-${String(process.pid)}.json`);
    await writeOwnerOnly(other, '{}');
    const owner = {};
    vi.stubEnv('GH_TOKEN', 'not-a-secret');
    const jail = await codexJail(own, bridge, bin);
    vi.unstubAllEnvs();
    try {
      if (!jail.ok) throw new Error(jail.error);
      const confined = jail.value.confined;
      if (confined === null) throw new Error(jail.value.said.join(''));
      const app = await warmServer(bin, {}, { confined, owner });
      if (!app.ok) throw new Error(app.error);
      const home = join(paths.home, 'vendor', 'chat-codex');
      const probed = await app.value.call('probe', { env: 'GH_TOKEN', write: [join(dir, 'made.txt'), join(home, 'made.txt'), past], read: [bridge.file, other], remove: home, port: bridge.port });
      if (!probed.ok) throw new Error(probed.error);
      const said = isObject(probed.value) ? probed.value : {};
      // Its home is written in but stays where the daemon writes: nothing can take its place.
      expect(said).toEqual({ env: null, home, wrote: ['ok', 'ok', 'EPERM'], read: ['ok', 'EPERM'], removed: 'EPERM', reached: 'ok' });
      expect(jail.value.said).toEqual([expect.stringContaining('Your commands run in Briefy’s sandbox')]);
    } finally {
      releaseServer(owner);
      if (jail.ok) jail.value.done();
      await bridge.close();
      await rm(past, { force: true });
      await rm(other, { force: true });
      await rm(installed, { recursive: true, force: true });
    }
  }, 60_000);

  // The same on the machine's own bubblewrap, unmocked: no jail is started, and the chat is told why.
  it.skipIf(insideJail() || !onBwrap)('starts nothing in the jail on this machine’s bubblewrap, and says it runs as the person', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one\n' }, 'base');
    const own = createOwnDoor({ permits: askingPermits, context: () => toolCtx(dir) });
    const bridge = await serveTools([], () => Promise.reject(new Error('no tool here')));
    try {
      const jail = await codexJail(own, bridge, process.execPath);
      expect(jail.ok ? [jail.value.confined, ...jail.value.said] : jail.error).toEqual([null, 'Your commands run as the user, outside any sandbox: this machine’s sandbox (bubblewrap) gives it a network of its own, where Briefy’s login forwarder and tool bridge cannot be reached.']);
    } finally { await bridge.close(); }
  });

  // Bubblewrap gives the jail a loopback of its own, carrying only the proxy in: the forwarder and the bridge are not there.
  it('runs as the person on bubblewrap, told why, where its model and Briefy’s tools would be out of reach', async () => {
    vi.spyOn(boundary, 'detectJailBackend').mockReturnValue(ok('bwrap'));
    const own = createOwnDoor({ permits: askingPermits, context: () => toolCtx(tmpdir()) });
    const bridge = await serveTools([], () => Promise.reject(new Error('no tool here')));
    try {
      const jail = await codexJail(own, bridge, process.execPath);
      expect(jail.ok ? [jail.value.confined, ...jail.value.said] : jail.error).toEqual([null, expect.stringContaining('Your commands run as the user, outside any sandbox: this machine’s sandbox (bubblewrap) gives it a network of its own')]);
    } finally {
      vi.restoreAllMocks();
      await bridge.close();
    }
  });
});
