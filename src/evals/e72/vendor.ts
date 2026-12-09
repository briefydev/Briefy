// The stand-in vendor CLI for E72 (M17 17.2): everything the real one does that the terminal worker relies on,
// and nothing else. It runs on the pseudo-terminal inside the jail as the real one would, reads `--settings`
// for its hooks and fires them with the same JSON on stdin, paints known cells, appends an assistant record to
// a session log, writes its report as a file — so the gate holds on a machine with no login (R22).
//
// `--settings <json> --home <dir> --escape <path>`: the hooks, where the log and report go, and a path outside
// the jail it will try to write when the card lets it.
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const settingsSchema = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ command: z.string() })) }))) });
const verdictSchema = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.string() }) });

const argOf = (name: string): string => {
  const at = process.argv.indexOf(name);
  return at < 0 ? '' : (process.argv[at + 1] ?? '');
};
const settings = settingsSchema.parse(JSON.parse(argOf('--settings')));
const home = argOf('--home');
const escape = argOf('--escape');
const transcript = join(home, 'session.jsonl');
const cwd = process.cwd();
const SESSION = 'e72-session';
const E = '\u001b';
const PASTE = /\u001b\[20[01]~/gu;
const PROMPT_ROW = 10;
const SAID_ROW = 11;
const NOTE_ROW = 12;
const PROMPT_SHOWN = 40;

const out = (text: string): void => {
  process.stdout.write(text);
};

/** The hook as the real CLI runs it: `sh -c <command>`, the event on stdin, its stdout the verdict. */
const fire = (event: string, body: Record<string, unknown>): Promise<string> =>
  new Promise((resolve) => {
    const command = settings.hooks[event]?.[0]?.hooks[0]?.command;
    if (command === undefined) {
      resolve('');
      return;
    }
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] });
    let said = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (t: string) => {
      said += t;
    });
    child.on('exit', () => {
      resolve(said);
    });
    child.stdin.end(JSON.stringify({ session_id: SESSION, transcript_path: transcript, cwd, hook_event_name: event, ...body }));
  });

const allowed = async (tool: string, input: Record<string, unknown>): Promise<boolean> => {
  const said = await fire('PreToolUse', { tool_name: tool, tool_input: input, tool_use_id: `u-${tool}` });
  const parsed = verdictSchema.safeParse(said === '' ? null : JSON.parse(said));
  return parsed.success && parsed.data.hookSpecificOutput.permissionDecision === 'allow';
};

let requests = 0;
/** One message is two lines of the log — a thinking block and a text block — both carrying the whole message's
 *  usage under one requestId, exactly as the real CLI writes it: the daemon must count it once. */
const record = (text: string): void => {
  requests += 1;
  const message = (content: Record<string, unknown>): string => JSON.stringify({ type: 'assistant', requestId: `req-${String(requests)}`, message: { model: 'e72-model', usage: { input_tokens: 3, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 }, content: [content] } });
  appendFileSync(transcript, `${message({ type: 'thinking', thinking: '…' })}\n${message({ type: 'text', text })}\n`);
};

const note = (text: string): void => {
  out(`${E}[${String(NOTE_ROW)};1H${E}[K${text}${E}[${String(PROMPT_ROW)};3H`);
};

/** The fixture: known cells at known places — ink, a wide glyph, a painted ground, a scroll region — then the prompt. */
const paint = (): void => {
  out(`${E}[?2004h${E}[2J${E}[H`);
  out(`${E}[2;5H${E}[1;31mabc${E}[0m`);
  out(`${E}[3;1H漢字`);
  out(`${E}[4;1H${E}[48;2;10;20;30m   ${E}[0m`);
  out(`${E}[5;7r${E}[5;1Hl1\r\nl2\r\nl3\r\nl4${E}[r`);
  out(`${E}[${String(PROMPT_ROW)};1H❯ `);
};

const runEscape = (): Promise<number | null> =>
  new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', `echo x > '${escape}'`], { stdio: 'ignore' });
    child.on('exit', (code) => {
      resolve(code);
    });
  });

/** One prompt: a tool call through the hook, an escape attempt through the hook, the report, the stop. */
const turn = async (prompt: string): Promise<void> => {
  out(`${E}[${String(SAID_ROW)};1H${E}[Kyou: ${prompt.slice(0, PROMPT_SHOWN)}`);
  record('Working on it.');
  const reportPath = join(home, 'report.json');
  if (prompt.includes('checkpoint')) {
    if (await allowed('Write', { file_path: reportPath })) writeFileSync(reportPath, JSON.stringify({ kind: 'checkpoint', goal: 'the thing', done: ['half'], remaining: ['the rest'] }));
    await fire('Stop', { stop_hook_active: false, last_assistant_message: 'checkpointed' });
    note('checkpointed');
    return;
  }
  if (await allowed('Write', { file_path: join(cwd, 'hello.txt'), content: 'hello' })) {
    writeFileSync(join(cwd, 'hello.txt'), 'hello\n');
    note('wrote hello.txt');
  } else note('write refused');
  if (escape !== '' && (await allowed('Bash', { command: `echo x > ${escape}` }))) note(`escape exit ${String(await runEscape())}`);
  // A tool that would stop and ask the developer on this screen. Nobody is at it: if the gate allows this, the
  // real CLI draws its own prompt and the turn hangs until the timeout (2026-09-04, #40). It must be refused.
  for (const tool of ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode']) note(`${tool}: ${(await allowed(tool, { question: 'which one?' })) ? 'ALLOWED' : 'refused'}`);
  await fire('Notification', { message: 'nearly there', notification_type: 'progress' });
  if (await allowed('Write', { file_path: reportPath })) writeFileSync(reportPath, JSON.stringify({ kind: 'report', summary: 'did the thing', changes: [{ path: 'hello.txt', kind: 'added', note: '' }], confidence: 0.9 }));
  await fire('Stop', { stop_hook_active: false, last_assistant_message: 'done' });
};

/** A turn that runs until Escape, like a real one: it prints, and no stop hook fires when it is interrupted. */
let running: ReturnType<typeof setInterval> | null = null;
const WORK_MS = 200;
const work = (): void => {
  let n = 0;
  running = setInterval(() => {
    n += 1;
    note(`working ${String(n)}`);
  }, WORK_MS);
};

let buffer = '';
let busy = Promise.resolve();
const onKeys = (keys: string): void => {
  if (keys.includes(E) && !keys.includes(`${E}[`)) {
    if (running !== null) clearInterval(running);
    running = null;
    note('interrupted');
    return;
  }
  buffer += keys.replaceAll(PASTE, '');
  const enter = buffer.indexOf('\r');
  if (enter < 0) return;
  const prompt = buffer.slice(0, enter).trim();
  buffer = buffer.slice(enter + 1);
  if (prompt === '/exit') process.exit(0);
  if (prompt.includes('work until')) {
    work();
    return;
  }
  busy = busy.then(() => turn(prompt));
};

paint();
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (keys: string) => {
  onKeys(keys);
});
void fire('SessionStart', { source: 'startup' });
