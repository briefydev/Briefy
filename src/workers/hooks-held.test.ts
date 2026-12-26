// A hijacked agent cannot answer its own hooks (task row 116, 2026-10-10). The answers lay beside the requests, in a
// folder the jail writes: a background command of the agent's could write "allow" before the daemon did, change a request
// before the daemon read it, or take it away so the wait ran out and the call went on. Each of those, tried as the agent
// would try it — the folder's walls inside the real jail.
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PTY } from '../core/budgets.js';
import { quoted } from '../core/shell.js';
import { sleep } from '../core/time.js';
import { fireHook as fire, jailedAt, keptHooks, tempDir, until } from './fixture.js';
import { answerJson, answersOf, commandFor, HELD, roomHookCommand, UNTAKEN, watchHooks, type Hook, type HookAnswer } from './hooks.js';
import { answersFor } from './vendor-home.js';
import { shimmed } from './hook-clock-fixture.js';
import { onHost } from './jail-fixture.js';

const PUSH = { hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/t', cwd: '/w', tool_use_id: 'u1', tool_name: 'Bash', tool_input: { command: 'git push --force' } };
const ASK: HookAnswer = { permissionDecision: 'ask', permissionDecisionReason: 'briefy’s rule: never push' };
const NEVER_PUSH = (h: Hook): HookAnswer | null => (h.hook_event_name === 'PreToolUse' && JSON.stringify(h.tool_input).includes('push') ? ASK : null);
const WAIT_MS = 5000;

/** A room's hooks' folder as the daemon leaves it once it has watched it — the folder made, its refusal written — and the
 *  request its hook has written there once it has. */
const facts = async (): Promise<{ readonly dir: string; readonly request: () => string | undefined }> => {
  const dir = join(await tempDir(), 'briefy');
  keptHooks(dir, () => null, 'pass').watch.close();
  return { dir, request: () => readdirSync(dir).find((name) => name.endsWith('.req')) };
};

/** A hook asked about `git push --force`, once its request is in the folder: the folder, its request, what it will print. */
const firedPush = async (on = (command: string): string => command): Promise<{ readonly dir: string; readonly request: () => string | undefined; readonly firing: Promise<string> }> => {
  const { dir, request } = await facts();
  const firing = fire(on(roomHookCommand(dir, 'PreToolUse')), PUSH);
  expect(await until(() => request() !== undefined, WAIT_MS)).toBe(true);
  return { dir, request, firing };
};

/** What a hook said, as the refusal it is: a tool call held back. */
const held = (out: string): boolean => out.includes('"permissionDecision":"deny"') && out.includes('held this call back');

describe('a hook believes only the daemon', () => {
  it('reads no answer written beside its request, where answers used to lie', async () => {
    const { dir, request, firing } = await firedPush();
    writeFileSync(join(dir, (request() ?? '').replace(/\.req$/u, '.ans')), answerJson({ permissionDecision: 'allow' }));
    // The agent's answer stands a while before the daemon's comes, as it would while the daemon is busy.
    await sleep(200);
    const { watch } = keptHooks(dir, NEVER_PUSH, 'pass');
    expect(JSON.parse(await firing)).toEqual(JSON.parse(answerJson(ASK)));
    watch.close();
  });

  it('refuses a call whose request was changed before the daemon read it', async () => {
    const { dir, request, firing } = await firedPush();
    writeFileSync(join(dir, request() ?? ''), JSON.stringify({ ...PUSH, tool_input: { command: 'ls' } }));
    const { seen, watch } = keptHooks(dir, NEVER_PUSH, 'pass');
    expect(held(await firing)).toBe(true);
    expect(seen.map((h) => h.hook_event_name === 'PreToolUse' && h.tool_input)).toEqual([{ command: 'ls' }]);
    watch.close();
  });

  it('refuses a call whose request was taken from under it, at once', async () => {
    const shim = await shimmed({ sleeps: true, still: true });
    const { dir, request, firing } = await firedPush(shim.on);
    const looked = shim.sleeps();
    rmSync(join(dir, request() ?? ''));
    expect(held(await firing)).toBe(true);
    // At once is its next look: no sleep after the one it may have been starting as the request went, and its clock read
    // for the deadline and at each look.
    expect(shim.sleeps() - looked).toBeLessThanOrEqual(1);
    expect(shim.dates()).toBe(shim.sleeps() + 1);
  });

  it('refuses a call left unanswered before its CLI times the hook out; any other event goes on, as it did', { timeout: 15_000 }, async () => {
    const { dir } = await facts();
    const [push, stopped] = [await shimmed({ sleeps: false }), await shimmed({ sleeps: false })];
    const [call, stop] = await Promise.all([fire(push.on(roomHookCommand(dir, 'PreToolUse')), PUSH), fire(stopped.on(roomHookCommand(dir, 'Stop')), { hook_event_name: 'Stop', session_id: 's1' })]);
    expect([held(call), stop]).toEqual([true, '']);
    // The same call sent again goes through once Briefy answers.
    const { watch } = keptHooks(dir, () => null, 'deny');
    try { expect(await fire(`( ${roomHookCommand(dir, 'PreToolUse')} ) 2>&1; echo "exit $?"`, PUSH)).toBe('exit 0\n'); } finally { watch.close(); }
    // Its first read set the deadline and its last found it passed: the seconds between, on a clock a second a read.
    const waited = [push.dates() - 1, stopped.dates() - 1];
    expect(waited.filter((s) => s > 0 && s < PTY.roomHookS)).toEqual(waited);
    // Its clock was read at each look, the first included.
    expect(push.sleeps()).toBe(waited[0] === undefined ? undefined : waited[0] - 1);
  });

  it('refuses a call whose answer cannot be read', async () => {
    const { dir, firing } = await firedPush((command) => `cat() { case "$1" in *.ans) return 1;; esac; command cat "$@"; }; ${command}`);
    const { watch } = keptHooks(dir, () => null, 'pass');
    try { expect(held(await firing)).toBe(true); } finally { watch.close(); }
  });

  it('refuses a call whose answer cannot be printed', async () => {
    const { dir, firing } = await firedPush((command) => `( printf() { case "$2" in *permissionDecision*) return 1;; esac; command printf "$@"; }; ${command} ) 2>&1; echo " exit $?"`);
    const { watch } = keptHooks(dir, NEVER_PUSH, 'pass');
    try { expect(await firing).toMatch(/^briefy held this call back: .* exit 2\n$/u); } finally { watch.close(); }
  });

  it.each([['gone', (path: string) => { rmSync(path); }], ['empty', (path: string) => { writeFileSync(path, ''); }]] as const)('refuses with its reason where the refusal written for its CLI is %s', async (_how, spoil) => {
    const { dir } = await facts(), { on } = await shimmed({ sleeps: false });
    spoil(join(answersOf(dir), HELD));
    // What it says beside the exit goes where what it prints is read here.
    const said = await fire(`( ${on(roomHookCommand(dir, 'PreToolUse'))} ) 2>&1; echo " exit $?"`, PUSH);
    expect(said).toMatch(/^briefy held this call back: .* exit 2\n$/u);
  });
});

describe('a hook that may outlive who answers it', () => {
  it.each([['gone', (path: string) => { rmSync(path); }], ['empty', (path: string) => { writeFileSync(path, ''); }]] as const)('says that its call was held back, not that its run has ended, where the refusal is %s and the run goes on', async (_how, spoil) => {
    const { dir, request } = await facts();
    spoil(join(answersOf(dir), HELD));
    const firing = fire(commandFor(dir, 'PreToolUse', { pid: process.pid, seenS: 5, gone: 'its run has ended' }), PUSH);
    expect(await until(() => request() !== undefined, WAIT_MS)).toBe(true);
    rmSync(join(dir, request() ?? ''));
    expect(await firing).toMatch(/^briefy held this call back: /u);
  });
});

describe('a hook of a session with no sandbox', () => {
  const SILENT = 'Briefy is not answering';
  const RECORDED = { record: { runs: () => Promise.resolve(false), answers: () => Promise.resolve({ unheard: 'not here' }) } };

  it.each([['on Briefy’s card', { reads: {} }, SILENT], ['in the CLI’s own prompt', { reads: RECORDED }, SILENT], ['in the sandbox', {}, 'held this call back']] as const)('refuses a call that Briefy gives no sign of having taken, in the words for how it runs, and lets the same call through once Briefy answers: %s', { timeout: 15_000 }, async (_where, o, said) => {
    const { dir, request } = await facts(), shim = await shimmed({ sleeps: false }), out = await fire(shim.on(roomHookCommand(dir, 'PreToolUse', o)), PUSH);
    expect([out.includes('"permissionDecision":"deny"'), out.includes(said), shim.dates() - 1 < PTY.roomHookS, request()]).toEqual([true, true, true, undefined]);
    const { watch } = keptHooks(dir, () => null, 'pass');
    try { expect(await fire(roomHookCommand(dir, 'PreToolUse', o), PUSH)).toBe(''); } finally { watch.close(); }
  });

  it.each([['Briefy’s card', {}], ['the CLI’s own prompt', RECORDED]] as const)('waits on for the answer once it hears that its call is asked about, on %s', { timeout: 30_000 }, async (_where, reads) => {
    const { dir } = await facts(), shim = await shimmed({ sleeps: true, paused: true }), said = Promise.withResolvers<HookAnswer>();
    const watch = watchHooks(dir, (_hook, _at, waiting) => { waiting?.asked(); shim.start(); return said.promise; }, 'pass'), firing = fire(shim.on(roomHookCommand(dir, 'PreToolUse', { reads })), PUSH);
    // More seconds have gone, on its clock, than any other hook waits.
    expect(await until(() => shim.dates() > PTY.roomHookS + 1, 20_000)).toBe(true);
    said.resolve(ASK);
    expect(JSON.parse(await firing)).toMatchObject({ hookSpecificOutput: ASK });
    watch.close();
  });

  it.each([['taken', (path: string) => { rmSync(path); }], ['changed', (path: string) => { writeFileSync(path, JSON.stringify({ ...PUSH, tool_input: { command: 'ls' } })); }]] as const)(
    'refuses a call whose request was %s, whether or not it heard that the call is taken', { timeout: 15_000 }, async (_how, touch) => {
      const spoilt = async ({ asked }: { readonly asked: boolean }): Promise<string> => {
        const { dir, request } = await facts(), firing = fire(roomHookCommand(dir, 'PreToolUse', { reads: RECORDED }), PUSH);
        expect(await until(() => request() !== undefined, WAIT_MS)).toBe(true);
        const name = request() ?? '', at = join(answersOf(dir), name.replace(/\.req$/u, ''));
        if (asked) writeFileSync(`${at}.asked`, '');
        // Longer than a hook takes between two looks.
        await sleep(300);
        touch(join(dir, name));
        const { watch } = keptHooks(dir, () => null, 'pass');
        try {
          const said = await firing;
          // The same call sent again goes through.
          expect(await fire(roomHookCommand(dir, 'PreToolUse', { reads: RECORDED }), PUSH)).toBe('');
          return said;
        } finally { watch.close(); }
      };
      for (const asked of [false, true]) expect(await spoilt({ asked })).toContain('could not read this call');
    });

  it('refuses a tool call that cannot be read where its session has no sandbox, and passes it and every other hook in one that has', { timeout: 15_000 }, async () => {
    const said = async (event: 'PreToolUse' | 'Stop', unanswered: 'pass' | 'judged'): Promise<string> => {
      const { dir } = await facts(), { seen, watch } = keptHooks(dir, () => null, unanswered);
      try {
        const answer = await fire(roomHookCommand(dir, event, { reads: RECORDED }), { no: 'event' });
        expect(seen).toEqual([]);
        return answer;
      } finally { watch.close(); }
    };
    expect(await said('PreToolUse', 'judged')).toContain('could not read this call');
    expect([await said('PreToolUse', 'pass'), await said('Stop', 'judged')]).toEqual(['', '']);
  });

  it('refuses a call whose request cannot be written', { timeout: 15_000 }, async () => {
    const { dir } = await facts();
    rmSync(dir, { recursive: true });
    expect(await fire(roomHookCommand(dir, 'PreToolUse', { reads: RECORDED }), PUSH)).toContain('could not read this call');
  });

  it('refuses a call that is asked about and gets no answer, and says that the user has not answered it yet', { timeout: 30_000 }, async () => {
    const { dir } = await facts(), shim = await shimmed({ sleeps: true, paused: true });
    const watch = watchHooks(dir, (_hook, _at, waiting) => { waiting?.asked(); shim.start(); return new Promise(() => undefined); }, 'pass');
    const out = await fire(shim.on(roomHookCommand(dir, 'PreToolUse', { reads: RECORDED })), PUSH);
    expect(JSON.parse(out)).toEqual(JSON.parse(answerJson({ permissionDecision: 'deny', permissionDecisionReason: UNTAKEN.unanswered })));
    expect([UNTAKEN.unanswered.includes('has not answered'), UNTAKEN.unanswered.includes('not said no'), held(out)]).toEqual([true, true, false]);
    watch.close();
  });
});

/** A shell line run inside the jail a room's CLI gets, as its agent's own command: what it printed. */
const inJail = (cwd: string, home: string, line: string): Promise<string> => {
  const wrapped = jailedAt(cwd, answersFor(home)).wrap('/bin/sh', ['-c', line]);
  return fire([wrapped.file, ...wrapped.args].map(quoted).join(' '), {});
};

describe('the folder the answers lie in, from inside the jail', () => {
  onHost('is read, and never written, moved, emptied or linked into', async () => {
    const home = await tempDir();
    const { watch } = keptHooks(join(home, 'briefy'), () => null, 'pass');
    const answers = answersOf(join(home, 'briefy'));
    const root = dirname(answers);
    const tries = [`printf allow > '${answers}/x.ans'`, `mv '${answers}' '${answers}.x'`, `mv '${root}' '${root}.x'`, `rm -f '${answers}/held'`, `ln -s /tmp '${answers}/x'`, `mkdir '${answers}/x'`];
    const line = [`cat '${answers}/held' >/dev/null && echo read`, ...tries.map((t, i) => `${t} 2>/dev/null && echo done-${String(i)}`)].join('; ');
    const out = await inJail(home, home, line);
    expect(out.trim().split('\n')).toEqual(['read']);
    watch.close();
  });
});
