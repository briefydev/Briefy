// Throwaway: what the look after a script's end sees, waiting for its shell alone and for its whole group.
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { until } from './fixture.js';
import { onHost, signalGroup } from './jail-fixture.js';
import { leftAsking } from './keeper-left.js';
import { sessionMark, sessionTable } from './owned.js';
import { gone, markedProgram } from './session-fixture.js';

const script = "const c = require('node:child_process').spawn('/bin/sh', ['-c', 'while :; do sleep 0.2; done'], { detached: true, stdio: 'ignore' }); process.stdout.write(String(c.pid)); setInterval(() => {}, 1000);";
const over = (leader: number): boolean => { try { signalGroup(leader, 0); return false; } catch { return true; } };
const round = async (whole: boolean, n: number): Promise<string> => {
  const program = markedProgram(sessionMark('room-1'), script), said: unknown = await once(program.stdout, 'data'), shell = Number(String(said)), closed = once(program, 'close');
  const seen: string[] = [];
  const left = leftAsking(async () => {
    const states = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,etime=,comm='], { encoding: 'utf8' }).split('\n').filter((l) => l.trim().split(/\s+/u)[2] === String(shell));
    const read = await sessionTable();
    seen.push(read.ok ? `table ok, group in it ${JSON.stringify(read.value.filter((p) => p.pgid === shell).map((p) => [p.pid, p.ppid, p.name, p.mark, p.unread]))}, ps before it ${JSON.stringify(states)}` : `table failed: ${read.error}`);
    return read;
  });
  const direct = leftAsking();
  try {
    await left.closing('room-1'); await direct.closing('room-1');
    program.kill('SIGKILL'); await closed;
    left.keep('room-1', () => undefined); direct.keep('room-1', () => undefined);
    for (let i = 0; i < 2; i += 1) { await left.look(); await direct.look(); }
    await new Promise((r) => { setTimeout(r, (n * 7) % 200); });
    signalGroup(shell, 'SIGKILL');
    await until(() => (whole ? over(shell) : gone(shell)), 15_000);
    const looks = n % 2 === 0 ? direct : left;
    await looks.look();
    if (!looks.any()) return 'ended';
    await left.look();
    const first = `KEPT (${n % 2 === 0 ? 'plain look, then traced' : 'traced look'}) ${seen.slice(-2).join(' || ')}`;
    await new Promise((r) => { setTimeout(r, 500); });
    await looks.look();
    return `${first} || half a second later ${looks.any() ? 'still kept' : 'ended'}`;
  } finally { program.kill('SIGKILL'); if (!over(shell)) signalGroup(shell, 'SIGKILL'); }
};
for (const whole of [false, true]) onHost(`traces 150 ends, ${whole ? 'the whole group' : 'the shell alone'} awaited`, async () => {
  const said: string[] = [];
  for (let n = 0; n < 150; n += 1) { const r = await round(whole, n); said.push(r); if (r !== 'ended') console.log(`round ${String(n)} ${whole ? 'group' : 'shell'}: ${r}`); }
  console.log(`TRACE ${whole ? 'group' : 'shell'}: ${String(said.filter((r) => r === 'ended').length)} ended of ${String(said.length)}`);
  if (whole) expect(said.filter((r) => r !== 'ended')).toEqual([]);
}, 900_000);
it('is a trace', () => { expect(true).toBe(true); });
