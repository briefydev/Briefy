// Row 1, step 10: the app each side of the video runs — which one, on which port, and that what answers there is
// this checkout's app and nobody else's: not the owner's own dev server, not the side before still going.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from '../workers/env.js';
import { appOf, startApp } from './pr-app.js';
import { onHost } from '../workers/jail-fixture.js';

const STUBBORN_MS = 20_000;

/** A server on PORT that answers `said`; `stubborn` shrugs off SIGTERM the way a busy dev server can; `painted` says
 *  its URL the way Vite does under `CI`, the port in bold. */
const serve = (said: string, o: { readonly stubborn?: boolean; readonly painted?: boolean } = {}): string => {
  const port = o.painted === true ? "'\\x1b[1m' + process.env.PORT + '\\x1b[22m/'" : 'process.env.PORT';
  return `node -e "${o.stubborn === true ? "process.on('SIGTERM', () => undefined); " : ''}require('http').createServer((q, r) => r.end('${said}')).listen(process.env.PORT, () => console.log('ready at http://localhost:' + ${port}))"`;
};

const listening = (port: number): Promise<Server> =>
  new Promise((resolve) => {
    const s = createServer((_q, r) => r.end('the owner’s own app'));
    s.listen(port, '127.0.0.1', () => {
      resolve(s);
    });
  });

const down = (url: string): Promise<string> => fetch(url).then(() => 'up', () => 'down');

describe('the app', () => {
  it('is declared, or a dev script, or none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-app-'));
    expect(appOf(dir)).toBeNull();
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    expect(appOf(dir)).toEqual({ kind: 'web', run: 'npm run dev', url: '' });
    writeFileSync(join(dir, '.briefy.json'), JSON.stringify({ checks: [], app: { run: 'make serve', url: 'http://localhost:8080' } }));
    expect(appOf(dir)).toEqual({ kind: 'web', run: 'make serve', url: 'http://localhost:8080' });
    writeFileSync(join(dir, '.briefy.json'), JSON.stringify({ checks: [], app: { terminal: 'cargo run --' } }));
    expect(appOf(dir)).toEqual({ kind: 'terminal', run: 'cargo run --' });
  });

  // The branch's `.briefy.json` is the worker's: a URL it names is where the owner's own browser would be walked.
  it('a declared URL is this machine’s loopback or none — never a site the branch names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-app-'));
    writeFileSync(join(dir, '.briefy.json'), JSON.stringify({ checks: [], app: { run: 'make serve', url: 'https://example.com/login' } }));
    expect(appOf(dir)).toEqual({ kind: 'web', run: 'make serve', url: '' });
  });

  it('a package that ships a program is a terminal app, run by its start script or its bin — whatever its dev script does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-app-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ bin: { greet: 'bin/greet.js' }, scripts: { dev: 'node scripts/dev.mjs' } }));
    expect(appOf(dir)).toEqual({ kind: 'terminal', run: 'node bin/greet.js' });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ bin: 'cli.js', scripts: { start: 'tsx src/cli.ts', dev: 'x' } }));
    expect(appOf(dir)).toEqual({ kind: 'terminal', run: 'npm start' });
  });

  onHost('starts on the port it is handed, is found at the URL it prints, and stops', async () => {
    const port = await freePort();
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: serve('hi'), url: '' }, port);
    expect(up.ok && up.value.url).toBe(`http://localhost:${String(port)}`);
    if (!up.ok) return;
    expect(await (await fetch(up.value.url)).text()).toBe('hi');
    await up.value.stop();
    expect(await down(up.value.url)).toBe('down');
  });

  // Vite paints its port bold whenever `CI` is set, which the film sets: the URL read through the paint, not past it.
  // Proof runs 13 and 15: all a PR said of its crashed app was `}` — the close of the error's dump.
  onHost('an app that exits before it answers is said by the line naming its error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-app-'));
    const dump = ['Error: listen EADDRINUSE: address already in use ::1:5173', '    at Server.setupListenHandle {', "  code: 'EADDRINUSE'", '}'];
    writeFileSync(join(dir, 'crash.js'), `${dump.map((l) => `console.error(${JSON.stringify(l)});`).join('\n')}\nprocess.exit(1);\n`);
    const up = await startApp(dir, { kind: 'web', run: 'node crash.js', url: '' }, await freePort());
    expect(up.ok ? '' : up.error).toBe('the app exited (1) before it answered: Error: listen EADDRINUSE: address already in use ::1:5173');
  });

  onHost('is found at a URL it prints in colour', async () => {
    const port = await freePort();
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: serve('painted', { painted: true }), url: '' }, port);
    expect(up.ok && up.value.url).toBe(`http://localhost:${String(port)}/`);
    if (up.ok) await up.value.stop();
  });

  // The branch's app is the worker's code, and on full-auto it runs with nobody asked: in the film's jail, as the
  // terminal kind's shell does (`pr-term.ts filmShell`) — never as the owner, with the daemon's secrets.
  onHost('runs in the film’s jail: no secret from the daemon’s environment, no write outside its checkout', async () => {
    const outside = join(homedir(), `briefy-film-escape-${String(process.pid)}`);
    process.env['BRIEFY_FILM_PROBE_TOKEN'] = 'leaked';
    const probe = `node -e "let w='written';try{require('fs').writeFileSync('${outside}','x')}catch(e){w=e.code}require('http').createServer((q,r)=>r.end((process.env.BRIEFY_FILM_PROBE_TOKEN||'none')+' '+w)).listen(process.env.PORT,()=>console.log('ready at http://localhost:'+process.env.PORT))"`;
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: probe, url: '' }, await freePort());
    delete process.env['BRIEFY_FILM_PROBE_TOKEN'];
    const said = up.ok ? await (await fetch(up.value.url)).text() : up.error;
    if (up.ok) await up.value.stop();
    rmSync(outside, { force: true });
    // macOS's seatbelt says the one, Linux's read-only bind the other.
    expect(said).toMatch(/^none (?:EPERM|EROFS)$/u);
  });

  onHost('a declared URL is asked for by its own port', async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${String(port)}`;
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: serve('declared'), url }, await freePort());
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(await (await fetch(url)).text()).toBe('declared');
    await up.value.stop();
  });

  onHost('a declared URL someone else already answers is refused, never filmed as this checkout', async () => {
    const port = await freePort();
    const owners = await listening(port);
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: serve('branch'), url: `http://127.0.0.1:${String(port)}` }, port);
    owners.close();
    expect(up.ok ? '' : up.error).toContain('already answers before the app starts');
  });

  onHost('stop waits until the port is free, even from an app that ignores SIGTERM', async () => {
    const up = await startApp(mkdtempSync(join(tmpdir(), 'briefy-app-')), { kind: 'web', run: serve('stubborn', { stubborn: true }), url: '' }, await freePort());
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    await up.value.stop();
    expect(await down(up.value.url)).toBe('down');
  }, STUBBORN_MS);
});
