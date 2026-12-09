// The real-machine drive (2026-09-24): Briefy run the way a person runs it — the real TUI on a pty, the real models
// on this machine's logins — through the seams the evals stand in for, each one timed and judged. The evals prove
// each part against a stand-in; the owner's night of 2026-09-23 failed between the parts — a screenshot whose name
// has spaces, a card left under a stopped turn holding the browser for two hours, a codex front with no tools —
// every one of them green in the evals. Run it before a lane is called done:
//
//   npm run drive:live            the checks below, a table, exit 1 on any miss
//
// A throwaway home and repo under ~ (gone after); the person's own Briefy is never touched: only ~/.briefy
// registers the browser host, and no page is opened in their browser (`BRIEFY_OPEN_PAGES=never`). The models are
// real, so a run spends a few plan turns.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { openDb } from '../src/memory/db.js';

const ROOT = join(import.meta.dirname, '..');
const NAME = `live-${String(process.pid)}`;
const base = mkdtempSync(join(homedir(), '.briefy-live-'));
const home = join(base, 'home');
const repo = join(base, 'repo');
// `INIT_CWD`: where `drive start` runs the program — npm sets it to the checkout this was run from.
const env = { ...process.env, BRIEFY_HOME: home, BRIEFY_OPEN_PAGES: 'never', INIT_CWD: repo };
const TURN_MS = 120_000;
const STOP_MS = 5000;
const BOOT_MS = 60_000;
const POLL_MS = 250;
const ESC = '\u001b';

type Row = { readonly check: string; readonly ok: boolean; readonly s: number; readonly said: string };
type Event = { readonly id: number; readonly type: string; readonly body: Record<string, unknown> };

const drive = (...args: readonly string[]): string => execFileSync(process.execPath, [...process.execArgv, join(ROOT, 'scripts', 'drive.mts'), ...args], { cwd: ROOT, env, encoding: 'utf8' });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The events after `from`, off the throwaway home's own store. */
const eventsAfter = (from: number): readonly Event[] => {
  const db = openDb(join(home, 'briefy.sqlite'));
  try {
    const rows = db.prepare('select id, type, body from events where id > ? order by id').all(from) as { id: number; type: string; body: string }[];
    return rows.map((r) => ({ id: r.id, type: r.type, body: JSON.parse(r.body) as Record<string, unknown> }));
  } finally {
    db.close();
  }
};
const lastId = (): number => eventsAfter(0).at(-1)?.id ?? 0;

/** What a turn left: its events, its words, how long it took — or what was on screen when it did not end. */
type Turned = { readonly events: readonly Event[]; readonly said: string; readonly ms: number; readonly ended: boolean };
const until = async (from: number, done: (es: readonly Event[]) => boolean, ms: number): Promise<Turned> => {
  const began = Date.now();
  let es: readonly Event[] = [];
  while (Date.now() - began < ms) {
    es = eventsAfter(from);
    if (done(es)) break;
    await sleep(POLL_MS);
  }
  const said = es.filter((e) => e.type === 'turn.delta').map((e) => String(e.body['text'] ?? '')).join('');
  return { events: es, said, ms: Date.now() - began, ended: done(es) };
};
const ended = (es: readonly Event[]): boolean => es.some((e) => e.type === 'turn.done' || e.type === 'turn.error') || es.some((e) => e.type === 'question.asked');
const say = async (line: string, ms = TURN_MS): Promise<Turned> => {
  const from = lastId();
  drive('keys', NAME, line, 'Enter');
  return until(from, ended, ms);
};
/** The first of `texts` on the screen, once one is; throws after a minute. */
const onScreen = async (texts: readonly string[]): Promise<string> => {
  const began = Date.now();
  while (Date.now() - began < BOOT_MS) {
    const screen = drive('screen', NAME);
    const found = texts.find((t) => screen.includes(t));
    if (found !== undefined) return found;
    await sleep(POLL_MS);
  }
  throw new Error(`none of ${texts.join(' / ')} on screen after ${String(BOOT_MS)} ms`);
};
/** The tools a turn called, by name. */
const tools = (t: Turned): readonly string[] => t.events.filter((e) => e.type === 'tool.called').map((e) => String(e.body['name'] ?? ''));
const row = (check: string, ok: boolean, t: Pick<Turned, 'ms' | 'said'>): Row => ({ check, ok, s: Math.round(t.ms / 100) / 10, said: t.said.replace(/\s+/gu, ' ').slice(0, 90) });

/** A PNG of a red circle and a blue square, in pure Node: what the picture check asks the model to name. */
const shapes = (): Buffer => {
  const w = 160;
  const h = 100;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y += 1) {
    const line = [0];
    for (let x = 0; x < w; x += 1) {
      const circle = (x - 45) ** 2 + (y - 50) ** 2 < 30 ** 2;
      const square = x >= 95 && x <= 145 && y >= 25 && y <= 75;
      line.push(...(circle ? [220, 30, 30] : square ? [30, 60, 220] : [255, 255, 255]));
    }
    rows.push(Buffer.from(line));
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};

const checks = async (): Promise<readonly Row[]> => {
  const rows: Row[] = [];
  const hi = await say('hi');
  rows.push(row('the front answers a line', hi.ended && hi.said !== '', hi));
  const read = await say('what does math.mjs export? read it');
  // Read, never recalled: a file is read each time it is asked about (`read_file`, `search`).
  rows.push(row('the front reads the repo with its tools', tools(read).some((n) => n === 'read_file' || n === 'search') && /add/iu.test(read.said), { ms: read.ms, said: `[${tools(read).join(', ')}] ${read.said}` }));
  // A drop is a bracketed paste of the path: every macOS screenshot's name has spaces.
  const shot = join(base, 'Screenshot 2026-09-24 at 1.20.00 AM.png');
  writeFileSync(shot, shapes());
  const from = lastId();
  drive('keys', NAME, `${ESC}[200~${shot}${ESC}[201~`, ' what shapes and colours are in this picture', 'Enter');
  const pic = await until(from, ended, TURN_MS);
  rows.push(row('a dropped screenshot reaches the model', /red/iu.test(pic.said) && /blue/iu.test(pic.said), pic));
  // The throwaway home is never paired, so a read raises whose-browser; Esc must take it down and open nothing.
  const card = await say('read news.ycombinator.com');
  const asked = card.events.some((e) => e.type === 'question.asked');
  const stopFrom = lastId();
  drive('keys', NAME, 'Esc');
  await sleep(POLL_MS);
  drive('keys', NAME, 'Esc');
  const stopped = await until(stopFrom, (es) => es.some((e) => e.type === 'question.answered') && es.some((e) => e.type === 'turn.error'), STOP_MS);
  const opened = eventsAfter(0).some((e) => e.type === 'browser.changed' && Number(e.body['own'] ?? 0) > 0);
  rows.push(row('Esc takes a stopped turn\'s card down and opens nothing', asked && stopped.ended && !opened, { ms: card.ms + stopped.ms, said: stopped.events.map((e) => e.type).join(' ') }));
  const use = await say('/use codex-thread:gpt-5.6-luna', STOP_MS * 2);
  if (/no such front/iu.test(use.said)) rows.push(row('a codex front holds the tools (no codex login here: skipped)', true, use));
  else {
    const codex = await say('what does math.mjs export? read it with your tools');
    rows.push(row('a codex front holds the tools', tools(codex).length > 0 && /add/iu.test(codex.said), { ms: codex.ms, said: `[${tools(codex).join(', ')}] ${codex.said}` }));
  }
  return rows;
};

const main = async (): Promise<number> => {
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(repo, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=drive', '-c', 'user.email=drive@localhost', 'commit', '-q', '-m', 'math'], { cwd: repo });
  try {
    drive('start', NAME, '--cols', '160', '--rows', '48', '--', process.execPath, join(ROOT, 'src', 'cli.ts'));
    // A fresh home asks whose model answers; the first one offered is taken.
    // The picker is drawn over a composer that is already on screen: it is looked for first.
    if (await onScreen(['model for you', 'Ask briefy']) === 'model for you') drive('keys', NAME, 'Enter');
    await onScreen(['Ask briefy']);
    const rows = await checks();
    const width = Math.max(...rows.map((r) => r.check.length));
    for (const r of rows) process.stdout.write(`${r.ok ? 'ok  ' : 'MISS'}  ${r.check.padEnd(width)}  ${String(r.s).padStart(5)} s  ${r.said}\n`);
    const missed = rows.filter((r) => !r.ok).length;
    process.stdout.write(`${String(rows.length - missed)}/${String(rows.length)} held\n`);
    return missed === 0 ? 0 : 1;
  } finally {
    try {
      drive('stop', NAME);
    } catch {
      // never started
    }
    execFileSync(process.execPath, [...process.execArgv, join(ROOT, 'src', 'cli.ts'), 'stop'], { cwd: ROOT, env, stdio: 'ignore' });
    rmSync(base, { recursive: true, force: true });
  }
};

process.exitCode = await main();
