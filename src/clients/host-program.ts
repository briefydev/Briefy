// The native messaging host as a program of its own (2026-09-24): plain JavaScript, written into the home beside
// the host script and run by the runtime's own binary — node or bun, never the checkout. A browser's child that
// reads a checkout in ~/Documents hangs on macOS's privacy prompt (the owner's Brave did, for an hour, and Chrome
// for Testing did in every browser eval run from a worktree there): `briefy browser host` on the source is a runtime
// loading the checkout, so the script runs this instead — on every ask, as no file holds the token. It does what `hostVerb` does
// (`browser-host.ts`): one framed ask in, `browser.key` asked on the home's socket (one JSON object a line, R25),
// one framed answer out. The compiled binary lives outside such folders and keeps its own verb.

/** The program's source, whole. Nothing but the runtime's own modules, so nothing is read but itself. */
export const HOST_PROGRAM_SOURCE = `// Briefy's native messaging host program: written by the daemon on every start; do not edit.
import { createConnection } from 'node:net';
import { join } from 'node:path';
const WAIT_MS = 5000;
const home = process.env.BRIEFY_HOME ?? '';
const socket = join(home, 'briefy.sock');
const framed = (m) => {
  const body = Buffer.from(JSON.stringify(m));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};
const asked = () => new Promise((resolve) => {
  let got = Buffer.alloc(0);
  const done = (v) => { process.stdin.removeAllListeners(); process.stdin.pause(); resolve(v); };
  process.stdin.on('data', (c) => {
    got = Buffer.concat([got, c]);
    if (got.length >= 4 && got.length >= 4 + got.readUInt32LE(0)) done(got.subarray(4, 4 + got.readUInt32LE(0)).toString());
  });
  process.stdin.on('end', () => { done(null); });
});
const key = () => new Promise((resolve) => {
  const s = createConnection(socket);
  let rest = '';
  const end = (v) => { clearTimeout(late); s.destroy(); resolve(v); };
  const late = setTimeout(() => { end({ error: 'the daemon did not answer on ' + socket }); }, WAIT_MS);
  s.setEncoding('utf8');
  s.on('error', () => { end({ error: 'the daemon is not up on ' + socket + ' — run briefy' }); });
  s.on('connect', () => { s.write(JSON.stringify({ id: 1, method: 'browser.key' }) + '\\n'); });
  s.on('data', (d) => {
    rest += d;
    const lines = rest.split('\\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.id === 1) end(m.error === undefined ? m.result : { error: m.error });
    }
  });
});
const ask = await asked();
let parsed = null;
try { parsed = ask === null ? null : JSON.parse(ask); } catch {}
const answer = parsed !== null && parsed.type === 'key' ? await key() : { error: 'the host takes one ask: {"type":"key"}' };
process.stdout.write(framed(answer), () => { process.exit(0); });
`;
