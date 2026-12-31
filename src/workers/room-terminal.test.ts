// A room end to end (rooms P1b, task row 4): the room's own flags — its watching hooks among them — on a stand-in that
// runs those hooks as the vendor's CLI does, on a pseudo-terminal in the jail. What the room hears is what its row says.
import { existsSync, mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import { delimiter, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { differences } from '../evals/shared/capture-oracle.js';
import type { RoomNews, WorkerScreen } from './adapter.js';
import { captures } from './captures.js';
import { claudeCodeAdapter } from './claude-code.js';
import { roomArgs, ROOM_REFUSAL, ROOM_TITLES, ROOM_VERSIONS } from './claude-room.js';
import { FOLDER_ACCESS, USAGE_LIMIT } from './codex-room.js';
import { QUOTA_DIALOG } from './gemini-room.js';
import { askThroughDir, FACTS_ENV } from './browser-asks.js';
import { workerEnv } from './env.js';
import { heldDoors } from './egress-fixture.js';
import { NO_GOALS } from './goal-tools.js';
import { jailedAt, rawSpawn, screenText, tempDir, until } from './fixture.js';
import { briefyProgram, standInCli } from './room-fixture.js';
import { REFUSAL_STILL_MS } from './room-refusal.js';
import type { Titles } from './room-signals.js';
import { roomTerminal, type RoomTerminal } from './room-terminal.js';
import { answersOf } from './hooks.js';
import { answersFor } from './vendor-home.js';
import { onHost } from './jail-fixture.js';
import { eyeDriveFixture, screenshotFixture } from './browser-fixture.js';

const WAIT_MS = 10_000;
const LEFT_BEFORE_MS = 1000;
/** The dots a still-drawing program draws before it goes still: half a second of them, at one each 40 ms. */
const DOTS = 12;
/** How often a wait for words on the screen looks again. */
const DRAWN_MS = 25;

/** What a room tells, kept as it comes, and a wait that settles the moment what it has told holds: never a poll. */
type Listening = { readonly news: RoomNews[]; readonly told: (n: RoomNews) => undefined; readonly heard: (holds: (news: readonly RoomNews[]) => boolean) => Promise<void> };
const listening = (): Listening => {
  const news: RoomNews[] = [];
  const waiting = new Set<() => void>();
  return {
    news,
    told: (n) => {
      news.push(n);
      for (const check of waiting) check();
      return undefined;
    },
    heard: (holds) =>
      new Promise((resolve) => {
        const check = (): void => {
          if (!holds(news)) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
  };
};

type Opened = Omit<Listening, 'told'> & { readonly room: ReturnType<typeof roomTerminal>; readonly screen: WorkerScreen; readonly facts: string };

/** `left`: a hook request a program before this one left in the room's folder — or one the jail set back — a second
 *  before it starts. */
const openRoom = async (o: { readonly resume: boolean; readonly left?: string } & Pick<RoomTerminal, 'calls'>): Promise<Opened> => {
  const dir = await tempDir();
  const facts = join(dir, 'facts');
  mkdirSync(facts);
  if (o.left !== undefined) {
    const file = join(facts, `${z.object({ hook_event_name: z.string() }).parse(JSON.parse(o.left)).hook_event_name}.before.req`);
    writeFileSync(file, o.left);
    const before = new Date(Date.now() - LEFT_BEFORE_MS);
    utimesSync(file, before, before);
  }
  // A session taken up again is one the stand-in was prompted in before: it keeps them beside itself, as the CLI does.
  if (o.resume) mkdirSync(join(dir, 'sessions', 'the-session'), { recursive: true });
  const { news, told, heard } = listening();
  const room = roomTerminal({
    ...rawSpawn({ cwd: dir, onPermission: () => Promise.resolve('allow'), forbid: (tool, input) => (tool === 'Bash' && JSON.stringify(input).includes('push') ? 'never push from a room' : null) }),
    workerId: 'room-1',
    jail: jailedAt(dir, answersFor(dir)),
    told,
    capability: claudeCodeAdapter.capability,
    file: process.execPath,
    args: [standInCli(dir), ...roomArgs({ facts, cwd: dir, session: 'the-session', resume: o.resume, mcp: null, version: ROOM_VERSIONS.proven })],
    env: { ...workerEnv(), TERM: 'xterm-256color', CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' },
    factsDir: facts,
    titles: ROOM_TITLES,
    floor: 'ask',
    refusal: ROOM_REFUSAL,
    ...(o.calls === undefined ? {} : { calls: o.calls }),
  });
  if (room.screen === undefined) throw new Error('a room with no screen');
  return { news, heard, room, screen: room.screen, facts };
};

/** A room on a program of the test's own, which writes what it heard to the file it is handed; with an opening screen
 *  the room answers, and its CLI's refusal, where given. */
const bareRoom = async (program: (heard: string) => string, o: Pick<RoomTerminal, 'opening' | 'refusal' | 'told' | 'browser' | 'answerBrowser' | 'unheard' | 'promptSaid' | 'wallAsk'> & { readonly titles?: Titles } = { told: () => undefined }): Promise<{ readonly room: ReturnType<typeof roomTerminal>; readonly log: string; readonly facts: string }> => {
  const dir = await tempDir();
  const facts = join(dir, 'facts');
  mkdirSync(facts);
  // As a worker's jail is drawn (`vendor-home.ts answersFor`): the folder it is answered in, there and only read.
  mkdirSync(answersOf(facts), { recursive: true });
  const log = join(dir, 'heard');
  // Its program may load Briefy's own code, as a room's `briefy` command does.
  const room = roomTerminal({ ...rawSpawn({ cwd: dir, onPermission: () => Promise.resolve('allow') }), workerId: 'room-bare', jail: jailedAt(dir, { linked: briefyProgram(), answers: answersOf(facts) }), ...o, capability: claudeCodeAdapter.capability, file: process.execPath, args: ['-e', program(JSON.stringify(log))], env: { ...workerEnv(), TERM: 'xterm-256color' }, factsDir: facts, titles: o.titles ?? null, floor: 'deny' });
  return { room, log, facts };
};

/** A prompt told by a hook, as its file. */
const prompts = (facts: string): void => {
  const file = join(facts, 'UserPromptSubmit.one');
  writeFileSync(file, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'go' }));
  renameSync(file, `${file}.req`);
};

const states = (news: readonly RoomNews[]): readonly string[] => news.flatMap((n) => (n.kind === 'reading' ? [n.state] : []));

/** A key typed once the room has told idle. Two titles that come close together are read as the last one alone, so a
 *  program whose title works next waits for this key. */
const idleThenKey = async (heard: Listening['heard'], room: ReturnType<typeof roomTerminal>): Promise<void> => {
  await heard((seen) => states(seen).includes('idle'));
  room.screen?.type(Buffer.from('x'));
};

/** Whether `text` reaches the screen in time. The title that reads idle and the words after it are two writes, which
 *  a pseudo-terminal can hand over in two reads (Linux does): idle is told before the words are drawn. */
const shows = async (screen: WorkerScreen, text: string): Promise<boolean> => {
  const by = Date.now() + WAIT_MS;
  while (!(await screenText(screen)).includes(text)) {
    if (Date.now() > by) return false;
    await new Promise((resolve) => setTimeout(resolve, DRAWN_MS));
  }
  return true;
};

/** A fresh room, once its CLI waits for you. */
const idleRoom = async (): Promise<Opened> => {
  const opened = await openRoom({ resume: false });
  await opened.heard((news) => states(news).includes('idle'));
  return opened;
};

// F-e159: kept CLI bytes use the independent replay oracle. Live capture stays in e159/run.ts: explicit host setup; new
// recording files need additional scope.
describe('a room’s capture replay', () => {
  const kept = captures();

  it('has captures to replay', () => {
    expect(kept.map((c) => [c.cli, c.version])).toEqual(expect.arrayContaining([
      ['claude', '2.1.284'],
      ['claude', '2.1.286'],
      ['codex', '0.157.1'],
    ]));
    expect(kept.length).toBeGreaterThan(0);
  });

  it.each(kept.map((c) => ({
    name: `draws ${c.cli} ${c.version} as the reference does, at each of its ${String(c.steps.length)} steps`,
    capture: c,
  })))('$name', async ({ capture }) => {
    expect(await differences(capture)).toEqual([]);
  });
});

/** What a tool call set back before the program started is answered. */
const answerTo = async (call: object, o: Pick<RoomTerminal, 'calls'> = {}): Promise<unknown> => {
  const { room, facts } = await openRoom({ resume: false, ...o, left: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'the-session', ...call }) });
  const answer = join(answersOf(facts), 'PreToolUse.before.ans');
  expect(await until(() => existsSync(answer), WAIT_MS)).toBe(true);
  const said: unknown = JSON.parse(readFileSync(answer, 'utf8'));
  await room.close();
  return said;
};

describe('a room', () => {
  it('refuses to saturate production doors before attempting any bind', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(() => { throw new Error('production bind attempted'); });
    try {
      await expect(heldDoors()).rejects.toThrow('Saturation requires an isolated test door block');
      expect(listen).not.toHaveBeenCalled();
    } finally {
      listen.mockRestore();
    }
  });

  // Task row 113: a program let go for a switch or a reopen leaves its session's end in the room's folder as it closes,
  // and the next program on that folder read it as its own — the row said `unknown · its session ended` mid-switch.
  onHost('reads no hook a program before it left in its folder', async () => {
    const { news, heard, room } = await openRoom({ resume: false, left: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'the-session', reason: 'other' }) });
    await heard((told) => states(told).includes('idle'));
    expect(news.filter((n) => n.kind === 'reading' && n.line.includes('session ended'))).toEqual([]);
    await room.close();
  });

  // Task row 116: a file's time is the jail's to set, and a tool call set back before the program started went unjudged.
  it('judges a tool call however far back its file was set', async () => {
    expect(await answerTo({ tool_name: 'Bash', tool_input: { command: 'git push' } })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
  });

  it.each([['goes on with Briefy’s yes', { allowed: true }, { permissionDecision: 'allow' }], ['is refused in the words given', { refused: 'open Briefy' }, { permissionDecision: 'deny', permissionDecisionReason: 'open Briefy' }],
    ['is asked about by its CLI', { asks: 'it publishes' }, { permissionDecision: 'ask', permissionDecisionReason: 'Briefy asks first: it publishes' }]] as const)('with no sandbox, a call %s, and neither the sandbox’s paths nor its rule are read for it', async (_what, said, answered) => {
    const heard: unknown[] = [], input = { file_path: '/etc/hosts', content: 'git push' };
    const calls: RoomTerminal['calls'] = (call) => { heard.push(call); return Promise.resolve(said); };
    expect(await answerTo({ tool_use_id: 'c-1', transcript_path: '/a/log', cwd: '/elsewhere', tool_name: 'Write', tool_input: input }, { calls })).toMatchObject({ hookSpecificOutput: answered });
    expect(heard).toEqual([{ tool: 'Write', input, id: 'c-1', log: '/a/log', cwd: '/elsewhere' }]);
  });

  onHost('judges a call of a CLI that a command of the tab started, which moves its row to nothing', async () => {
    const { news, room, facts } = await idleRoom(), before = states(news).length, name = 'PreToolUse.nested';
    writeFileSync(join(facts, `${name}.req`), JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'another', nested: true, tool_name: 'Bash', tool_input: { command: 'git push' } }));
    const answer = join(answersOf(facts), `${name}.ans`);
    expect(await until(() => existsSync(answer), WAIT_MS)).toBe(true);
    expect(JSON.parse(readFileSync(answer, 'utf8'))).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    expect(states(news).slice(before)).not.toContain('working');
    await room.close();
  });

  onHost('owns its session, and its row follows the hooks and the title through a turn', async () => {
    const { news, heard, room, screen } = await idleRoom();
    expect(await shows(screen, 'stand-in · session the-session · no agent view')).toBe(true);
    screen.type(Buffer.from('npm test\r'));
    await heard((told) => told.some((n) => n.kind === 'claimed'));
    expect(news.filter((n) => n.kind === 'asked' || n.kind === 'claimed')).toEqual([{ kind: 'asked', prompt: 'npm test' }, { kind: 'claimed', text: 'did: npm test' }]);
    expect(states(news)).toEqual(expect.arrayContaining(['idle', 'working']));
    expect(states(news).at(-1)).toBe('idle');
    await room.close();
  });

  onHost('puts a never-rule to the developer as the CLI’s own question, and never answers anything else', async () => {
    const { heard, room, screen } = await idleRoom();
    screen.type(Buffer.from('git push\r'));
    await heard((told) => states(told).includes('needs you'));
    await heard((told) => told.some((n) => n.kind === 'claimed'));
    expect(await screenText(screen)).toContain('Hook requires confirmation: briefy’s rule: never push from a room'.replace('’', "'"));
    await room.close();
  });

  onHost('types a draft with no evidence as the line alone: an empty paste is a paste to a CLI', async () => {
    // Everything it hears, kept as it comes: a paste after the line would land in the file too.
    const { room, log } = await bareRoom((heard) => `process.stdout.write('\\x1b[?2004h> ');process.stdin.setRawMode(true);let got='';process.stdin.on('data',(d)=>{got+=d;require('node:fs').writeFileSync(${heard},JSON.stringify(got));});`);
    expect(await until(() => room.draft?.({ ask: 'continue', evidence: '' }) === true, WAIT_MS)).toBe(true);
    expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, PTY.draftQuietMs));
    expect(JSON.parse(readFileSync(log, 'utf8'))).toBe('continue');
    await room.close();
  });

  onHost('types a draft with no line as the paste alone, and says that it was typed', async () => {
    const { room, log } = await bareRoom((heard) => `process.stdout.write('\\x1b[?2004h> ');process.stdin.setRawMode(true);let got='';process.stdin.on('data',(d)=>{got+=d;require('node:fs').writeFileSync(${heard},JSON.stringify(got));});`);
    const typed: boolean[] = [];
    expect(await until(() => room.draft?.({ ask: '', evidence: 'one\ntwo', typed: (was) => { typed.push(was); } }) === true, WAIT_MS)).toBe(true);
    expect(await until(() => existsSync(log) && typed.length > 0, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, PTY.draftQuietMs));
    expect([JSON.parse(readFileSync(log, 'utf8')), typed]).toEqual(['\u001b[200~one\ntwo\u001b[201~', [true]]);
    await room.close();
  });

  onHost('says the size its screen was last given, through every resize', async () => {
    const { room } = await bareRoom(() => 'setTimeout(()=>{},5000)');
    expect(await until(() => room.screen?.resize({ cols: 90, rows: 30 }) === true, WAIT_MS)).toBe(true);
    expect(room.screen?.size).toEqual({ cols: 90, rows: 30 });
    await room.close();
  });

  onHost('drops a draft still waiting for a still screen once a key of yours comes: your words are never broken', async () => {
    // Drawing for half a second, so the draft waits; everything it hears kept as it comes.
    const { room, log } = await bareRoom((heard) => `process.stdout.write('\\x1b[?2004h> ');process.stdin.setRawMode(true);const t=setInterval(()=>process.stdout.write('.'),40);setTimeout(()=>clearInterval(t),500);let got='';process.stdin.on('data',(d)=>{got+=d;require('node:fs').writeFileSync(${heard},JSON.stringify(got));});`);
    expect(await until(() => room.draft?.({ ask: 'continue', evidence: '' }) === true, WAIT_MS)).toBe(true);
    room.screen?.type(Buffer.from('x'));
    expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, PTY.draftWaitMs));
    expect(JSON.parse(readFileSync(log, 'utf8'))).toBe('x');
    await room.close();
  });

  onHost('drops a draft whose places are still being asked once a key of yours comes: nothing of it is typed', async () => {
    const answers: (() => void)[] = [];
    const wallAsk = (): Promise<unknown> => new Promise<void>((answer) => { answers.push(answer); });
    const { room, log } = await bareRoom((heard) => `process.stdout.write('\\x1b[?2004h> ');process.stdin.setRawMode(true);let got='';process.stdin.on('data',(d)=>{got+=d;require('node:fs').writeFileSync(${heard},JSON.stringify(got));});`, { told: () => undefined, wallAsk });
    const typed: boolean[] = [];
    expect(await until(() => room.draft?.({ ask: 'see @late.png', evidence: '', typed: (was) => { typed.push(was); } }) === true, WAIT_MS)).toBe(true);
    // The key comes while the draft's place is still being asked; then the place answers.
    const key = (): boolean => { room.screen?.type(Buffer.from('x')); return true; };
    expect(await until(() => answers.length > 0 && key(), WAIT_MS)).toBe(true);
    expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
    answers.forEach((answer) => { answer(); });
    expect(await until(() => typed.length > 0, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, PTY.draftWaitMs));
    expect([JSON.parse(readFileSync(log, 'utf8')), typed]).toEqual(['x', [false]]);
    await room.close();
  });

  onHost('drops a draft still waiting for a still screen once a close begins', async () => {
    // It draws on after it is asked to stop, and keeps what it hears, until the close ends it for good.
    const { room, log } = await bareRoom((heard) => `process.on('SIGTERM',()=>{});process.stdout.write('\\x1b[?2004h> ');process.stdin.setRawMode(true);const t=setInterval(()=>process.stdout.write('.'),40);setTimeout(()=>clearInterval(t),500);process.stdin.on('data',(d)=>{require('node:fs').writeFileSync(${heard},JSON.stringify(String(d)));});`);
    expect(await until(() => room.draft?.({ ask: 'continue', evidence: '' }) === true, WAIT_MS)).toBe(true);
    await room.close();
    expect(existsSync(log)).toBe(false);
  });

  onHost('types a draft only once the screen is still: a CLI still redrawing does not get it mid-draw', async () => {
    // Bracketed paste on, then a fixed run of dots, one each 40 ms; how many it had drawn when it heard the draft is kept.
    const { room, log } = await bareRoom((heard) => `process.stdout.write('\\x1b[?2004h> ');let drawn=0;const t=setInterval(()=>{process.stdout.write('.');drawn+=1;if(drawn===${String(DOTS)})clearInterval(t);},40);process.stdin.setRawMode(true);process.stdin.on('data',()=>{require('node:fs').writeFileSync(${heard},JSON.stringify({drawn}));});setTimeout(()=>process.exit(0),3000);`);
    expect(await until(() => room.draft?.({ ask: 'fix it', evidence: 'it failed' }) === true, WAIT_MS)).toBe(true);
    expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
    // Every dot drawn before the draft came: typed mid-draw, it would have come with some still to draw.
    expect(z.object({ drawn: z.number() }).parse(JSON.parse(readFileSync(log, 'utf8')))).toEqual({ drawn: DOTS });
    await room.close();
  });

  onHost('answers the opening screen the room has already answered, with its own keys, until it has gone', async () => {
    // Codex drops a key typed as the screen first draws (task row 36): this one drops the first, and clears on the next.
    const { room, log } = await bareRoom((heard) => `process.stdout.write('  Folder access  here\\r\\n › 1. Open restricted\\r\\n   2. Quit\\r\\n');process.stdin.setRawMode(true);let n=0;process.stdin.on('data',(d)=>{n+=1;if(n<2)return;require('node:fs').appendFileSync(${heard},JSON.stringify(String(d)));process.stdout.write('\\x1b[2J\\x1b[H› Ask anything');});setTimeout(()=>process.exit(0),3000);`, { told: () => undefined, opening: FOLDER_ACCESS });
    expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, PTY.openingRetryMs * 3));
    expect(readFileSync(log, 'utf8')).toBe(JSON.stringify('\r'));
    await room.close();
  });

  onHost.each(['off', 'on'] as const)('answers a browser ask in the /drive room through its existing relay, its browser %s', async (word) => {
    // Use the real caller's atomic request publication on both paths. Publish the receipt atomically too: Linux can
    // notify the parent of a new file before its writer has finished filling it.
    const { png } = await screenshotFixture();
    // Run as `npm test` runs it, the checkout's own `node_modules/.bin` on PATH: the home's line then passes through the
    // checkout, and the program still reads its code there.
    vi.stubEnv('PATH', [join(briefyProgram()[0] ?? '', 'node_modules', '.bin'), process.env['PATH'] ?? ''].join(delimiter));
    const client = new URL('../clients/browser-pair.ts', import.meta.url).href;
    const writer = new URL('./hooks.ts', import.meta.url).href;
    const { room, log } = await bareRoom((heard) => `const fs=require('node:fs'),p=require('node:path');(async()=>{
      const {browserVerb}=await import(${JSON.stringify(client)});
      const {writeWhole}=await import(${JSON.stringify(writer)});
      const noDaemon=()=>Promise.reject(new Error('a room must use its existing relay'));
      ${word === 'off'
        ? `const read=await browserVerb(['read','https://example.com'],noDaemon);if(!read.ok)throw new Error(read.error);writeWhole(${heard},read.value);`
        : `const first=await browserVerb(['do','inspect the page'],noDaemon);if(!first.ok)throw new Error(first.error);const d=process.env.${FACTS_ENV};const file=fs.readdirSync(d).find(f=>f.startsWith('screenshot-'));const image=fs.readFileSync(p.join(d,file),'base64');const done=await browserVerb(['act','{"action":"answer","decision":"1","text":"Save"}'],noDaemon);writeWhole(${heard},JSON.stringify({image,done}));`}
      process.exit(0);
    })().catch(e=>{process.stderr.write(String(e));process.exit(1)});`,
    { told: () => undefined, ...(word === 'on' ? { browser: eyeDriveFixture(png) } : {}) });
    try {
      expect(await until(() => existsSync(log), WAIT_MS)).toBe(true);
      expect(readFileSync(log, 'utf8')).toBe(word === 'off' ? NO_GOALS : JSON.stringify({ image: png, done: { ok: true, value: 'Save' } }));
      expect(room.id).toBe('room-bare');
    } finally { await room.close(); vi.unstubAllEnvs(); }
  });

  onHost('forwards a cancelled file request to the resident browser callback without closing the room', async () => {
    const entered = Promise.withResolvers<AbortSignal | undefined>();
    const late = Promise.withResolvers<string>();
    const signals: (AbortSignal | undefined)[] = [];
    const { room, facts } = await bareRoom(() => 'process.stdin.resume()', {
      told: () => undefined,
      answerBrowser: (ask, signal) => {
        signals.push(signal);
        if (ask.text === 'next') return Promise.resolve('next completed');
        entered.resolve(signal);
        return late.promise;
      },
    });
    try {
      const stop = new AbortController();
      const pending = askThroughDir(facts, { hands: 'browser', kind: 'do', text: 'first' }, { signal: stop.signal });
      const signal = await entered.promise;
      if (signal === undefined) throw new Error('the room did not forward its browser request signal');
      const stopped = Promise.withResolvers<undefined>();
      signal.addEventListener('abort', () => { stopped.resolve(undefined); }, { once: true });
      stop.abort();
      expect(await pending).toEqual({ ok: false, error: 'the browser ask was taken back before the daemon answered' });
      await stopped.promise;
      expect(await askThroughDir(facts, { hands: 'browser', kind: 'do', text: 'next' })).toEqual({ ok: true, value: 'next completed' });
      late.resolve('too late');
      expect(signals.map((seen) => seen?.aborted)).toEqual([true, false]);
      expect(room.screen?.live()).toBe(true);
    } finally { late.resolve('too late'); await room.close(); }
  });

  // Task row 87: a when-rule's moment is the CLI's own word that a turn ended — never a quota stop, the hand-over's.
  onHost('tells a turn’s end in its CLI’s own word: done, or failed on an API error', async () => {
    const { news, heard, room, screen } = await idleRoom();
    const ended = (told: readonly RoomNews[]): readonly RoomNews[] => told.filter((n) => n.kind === 'ended');
    screen.type(Buffer.from('npm test\r'));
    await heard((told) => ended(told).length === 1);
    screen.type(Buffer.from('overloaded\r'));
    await heard((told) => ended(told).length === 2);
    expect(ended(news)).toEqual([{ kind: 'ended', how: 'done' }, { kind: 'ended', how: 'failed' }]);
    await room.close();
  });

  // Task row 52: a CLI out of quota, said where it says it — the first CLI's hook, Codex's error cell.
  onHost('hears its CLI say it is out of quota by its hook, and its row says so in the CLI’s words', async () => {
    const { news, heard, room, screen } = await idleRoom();
    screen.type(Buffer.from('limit\r'));
    await heard((told) => told.some((n) => n.kind === 'refused'));
    expect(news.filter((n) => n.kind === 'refused')).toEqual([{ kind: 'refused', words: "You've hit your session limit · resets 5pm" }]);
    expect(news.filter((n) => n.kind === 'reading').at(-1)).toEqual({ kind: 'reading', state: 'idle', line: "out of quota: You've hit your session limit · resets 5pm" });
    // A turn its quota ended is the hand-over's, never a when-rule's moment (task row 87).
    expect(news.some((n) => n.kind === 'ended')).toBe(false);
    await room.close();
  });

  onHost('reads its CLI’s refusal off the screen once a turn at work goes still there, and holds the turn ended on it', async () => {
    // At work by its progress bar, as a CLI no hook speaks for is; then Codex's error cell, and stillness.
    const { news, told, heard } = listening();
    const { room } = await bareRoom(() => `process.stdout.write('\\x1b]9;4;3\\x07working\\r\\n');setTimeout(()=>process.stdout.write('■ You’ve hit your usage limit. Upgrade to Plus\\r\\n'),300);setTimeout(()=>process.exit(0),${String(REFUSAL_STILL_MS * 4)});`, { refusal: USAGE_LIMIT, told });
    await heard((seen) => seen.some((n) => n.kind === 'refused'));
    expect(news.filter((n) => n.kind === 'refused')).toEqual([{ kind: 'refused', words: 'You’ve hit your usage limit. Upgrade to Plus' }]);
    expect(states(news)).toEqual(['working', 'idle']);
    await room.close();
  });

  onHost.each([['says once that no hook is heard from a CLI whose title works', false, [{ kind: 'setup', said: 'no hook is heard' }]], ['says nothing of the kind where one is', true, [{ kind: 'asked', prompt: 'go' }]]] as const)('%s', async (_what, hook, told) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { news, told: tell, heard } = listening();
      const { room, facts } = await bareRoom(() => `const t=(w)=>process.stdout.write('\\x1b]0;'+w+'\\x07');process.stdin.setRawMode(true);process.stdin.once('data',()=>t('✦  Two'));t('✦  One');setTimeout(()=>t('◇  Ready'),200);setInterval(()=>{},1000);`, { titles: { working: /^✦ /u, idle: /^◇ /u }, unheard: () => Promise.resolve('no hook is heard'), told: tell });
      await idleThenKey(heard, room);
      // The title's second turn starts no wait of its own.
      await heard((seen) => states(seen).lastIndexOf('working') > states(seen).indexOf('idle') && states(seen).includes('idle'));
      // Written well after the start: a file's time can lie a few milliseconds back.
      if (hook) {
        prompts(facts);
        await heard((seen) => seen.some((n) => n.kind === 'asked'));
      }
      await vi.advanceTimersByTimeAsync(4 * PTY.roomHookS * 1000);
      expect(news.filter((n) => n.kind === 'setup' || n.kind === 'asked')).toEqual(told);
      vi.useRealTimers();
      await room.close();
    } finally { vi.useRealTimers(); }
  });

  onHost('says what a prompt has the user know before the prompt itself', async () => {
    const { news, told, heard } = listening(), asked: string[] = [];
    const { room, facts } = await bareRoom(() => 'setInterval(()=>{},1000);', { told, promptSaid: (session) => { asked.push(session); return Promise.resolve('on another provider'); } });
    prompts(facts);
    await heard((seen) => seen.some((n) => n.kind === 'asked'));
    expect([asked, news.filter((n) => n.kind === 'setup' || n.kind === 'asked')]).toEqual([['s1'], [{ kind: 'setup', said: 'on another provider' }, { kind: 'asked', prompt: 'go' }]]);
    await room.close();
  });

  onHost('holds the turn its CLI’s refusal ended, whatever its title still says, until a hook speaks', async () => {
    // Gemini's title says "Working…" under its quota dialog (0.62.0): the screen moves on under it, and the turn stays ended.
    const { news, told, heard } = listening();
    const after = REFUSAL_STILL_MS * 2.5;
    const { room } = await bareRoom(() => `const t=(w)=>process.stdout.write('\\x1b]0;'+w+'\\x07');process.stdin.setRawMode(true);process.stdin.once('data',()=>{t('✦  Working…');setTimeout(()=>process.stdout.write('│ Usage limit reached for gemini-x. │\\r\\n│ /stats model for usage details │\\r\\n'),200);setTimeout(()=>{t('✦  Working… still');process.stdout.write('.');},${String(after)});setTimeout(()=>process.exit(0),${String(after + REFUSAL_STILL_MS)});});t('◇  Ready');`, { refusal: QUOTA_DIALOG, titles: { working: /^✦ /u, idle: /^◇ /u }, told });
    await idleThenKey(heard, room);
    await heard((seen) => seen.some((n) => n.kind === 'exit'));
    expect(news.filter((n) => n.kind === 'refused')).toEqual([{ kind: 'refused', words: 'Usage limit reached for gemini-x.' }]);
    expect(states(news)).toEqual(['idle', 'working', 'idle']);
    await room.close();
  });

  // Task row 53: Cursor says it nowhere its room can see — its vendor's answer does, which the room's login carries.
  it('hears its CLI’s refusal where its login hears it, its row out of quota — and stops listening once closed', async () => {
    const news: RoomNews[] = [];
    // The login's ear: the room listening, or nobody.
    const login: { listening: ((words: string) => void) | null } = { listening: null };
    const heard = (refused: (words: string) => void): (() => void) => {
      login.listening = refused;
      return () => {
        login.listening = null;
      };
    };
    const { room } = await bareRoom(() => `setTimeout(()=>process.exit(0),${String(WAIT_MS)});`, { refusal: { where: 'login', heard }, told: (n) => { news.push(n); return undefined; } });
    expect(login.listening).not.toBeNull();
    login.listening?.('Usage limit reached Upgrade to keep going');
    expect(news.filter((n) => n.kind === 'refused')).toEqual([{ kind: 'refused', words: 'Usage limit reached Upgrade to keep going' }]);
    expect(news.filter((n) => n.kind === 'reading').at(-1)).toEqual({ kind: 'reading', state: 'idle', line: 'out of quota: Usage limit reached Upgrade to keep going' });
    await room.close();
    expect(login.listening).toBeNull();
  });

  onHost('reopens the session it owns, and says when its program is gone', async () => {
    const { news, heard, room, screen } = await openRoom({ resume: true });
    await heard((told) => told.some((n) => n.kind === 'reading' && n.line.startsWith('resumed')));
    expect(news).toContainEqual({ kind: 'session', id: 'the-session' });
    screen.type(Buffer.from('crash\r'));
    await heard((told) => told.some((n) => n.kind === 'exit'));
    expect(screen.live()).toBe(false);
    await room.close();
  });
});
