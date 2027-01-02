// The handler table as a client drives it (R25): what one attachment answers about *its* repo, what it answers
// when it is attached to no repo at all, and where `rules.write` is allowed to write. Both rows were driven
// first against a real daemon on a throwaway BRIEFY_HOME — a daemon started in a folder git does not track
// handed `.ssh/id_rsa` and `.env` back through `repo.read`, and a symlink at `<worktrees>/escape` took the
// three rules files out of the home altogether (bugs.md, 2026-09-05).
import { planPath } from './plan-doc.js';
import { onHost } from '../workers/jail-fixture.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { CUT_OFF, type Off } from '../core/cut-off.js';
import { oneAtATime } from '../core/serialize.js';
import * as config from '../core/config.js';
import { listFiles } from '../core/files.js';
import { phoneWords } from '../core/phone-words.js';
import { isObject } from '../core/schema.js';
import { describe, expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import type { Stamped } from '../core/events.js';
import { boardPage, boardResult, frontListResult, frontToolsResult, previewResult, statusResult, STOP_NAMES_TURN, TASK_EVENT_LIMIT } from '../core/rpc.js';
import { PANEL_CLIENT, whoOf, type Who } from '../core/hello.js';
import { LOCAL_PICTURE_CHARS } from '../browser/sizes.js';
import { SENT_NAME, SENT_PICTURE_CHARS } from './sent-pictures.js';
import { PICTURES_TOO_LARGE } from '../core/sent-refusals.js';
import { saidOnTheBus } from '../ui/client.js';
import { OWN_WORK_HERE } from '../core/own-work.js';
import { NOT_SEVERAL } from '../core/card-words.js';
import { err, ok, valuesOf, type Result } from '../core/result.js';
import { UNDO_TAIL } from '../core/undo.js';
import { holdSettings, settingIn } from '../core/setting.js';
import { NO_AUTH } from '../evals/scripted.js';
import { adapterOf, bootScripted, capabilityNamed, mustBoot, quietWorker, reportWith, type WorkerEvent } from '../evals/kit.js';
import { ADAPTER_IDS, identityOf } from '../workers/adapter.js';
import { reasonOf, roleRunsSaid } from './roles.js';
import { commitFiles, tempDir, tempRepo, until, workedCheckout } from '../workers/fixture.js';
import { RULES_FILES } from '../workers/rules-files.js';
import { worktreeRoot } from '../workers/worktree.js';
import { turnText } from './fixture.js';
import { z } from 'zod';
import { attachRepo, bootFront, bootShared } from './boot.js';
import { NOT_A_REPO, type Booted } from './booted.js';
import { handlersFor } from './handlers.js';
import type { Asked } from './taking.js';
import { frontToolsHandler } from './front-tools.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import * as providers from '../providers/index.js';
import { useKeyRing } from '../providers/keys.js';
import { offlineCandidate } from '../providers/offline.js';
import { createFrontTools, createToolBridge } from '../providers/mcp-rpc.js';
import { repoState } from '../core/repo-state.js';
import { NO_SUPERVISOR } from './role-command.js';
import { COMMANDS } from '../core/commands.js';
import { BINDINGS } from '../ui/keys.js';
import { TOUR_METHODS } from './tour-routes.js';
import { act } from '../tools/act.js';
import { toolCtx } from '../tools/fixture.js';
import type { ToolContext } from '../tools/types.js';

const [ONE = 'codex'] = ADAPTER_IDS;

// F-e59 file ledger: run.ts + sets/e59.jsonl e59-01 ("surface"), M13.8 / plan §0f.
// The complete PATHS/CONSOLE_WAS fixtures and their task/date citations remain below.
// "e59-01 — live methods, terminal paths and SDK agree both ways" keeps the scripted
// quietWorker/tempRepo boot, actual handler keys, daemon methods, route predicates and SDK parser.
// "e59-01 — console: %s" keeps every retired capability and the original relay exception.
// Deck coverage moves to deck.test.ts's existing "reaches commands, tasks and files from one query",
// with the same empty rows/files and limit 100. tour-routes.test.ts checks the real tour table.
// Only the duplicate standalone run/set/registrations retire; E82 still drives commands.
const DAEMON_METHODS = ['repo.attach', 'repos.list', 'daemon.held', 'daemon.timers', 'daemon.stop', 'folders.list', 'project.roots', 'project.create', 'browser.pair', 'browser.key', 'phone.remove', 'daemon.update', 'ownwork.get', 'client.frame', 'hello', ...TOUR_METHODS];
const PATHS: Readonly<Record<string, string>> = {
  'client.frame': 'on connect the live client keeps its last drawn picture; briefy paints it before attaching (task row 128)',
  status: 'the banner and hint bar, drawn from status on connect',
  hello: 'on connect the side panel, `briefy say --wait` and `briefy mcp`\'s wait say what they read and hear (scale step 6b): rows as they change, one task alone',
  'turn.run': 'Enter on the composer · every slash command · the Deck (^Space)',
  'front.list': 'the first-run picker (P1) · /model, which shows every candidate and every role',
  'front.tools': 'never a developer action: briefy mcp reaches the chat’s existing tools on its own turn, behind the repo switch',
  'front.select': 'a digit on the picker · /use · l on the login card, after the vendor login runs here',
  'role.set': 'Tab on the picker to a role, then a digit or Enter · /role',
  'daemon.stop': 'briefy itself, on connect: a daemon running older code than the client is restarted · and `briefy stop` · `briefy restart` from the shell',
  'board.report': '/report · the worker pane closing report',
  'goal.status': 'on connect and after a goal event, briefy say --wait and the MCP wait tool read the saved result or open question for that goal',
  'transcript.since': 'on connect again, once the socket comes back: the conversation after the last event it heard (scale step 6b)',
  'board.since': 'on connect again, once the socket comes back: the rows written since (scale step 6b)',
  'board.list': 'the client on connect, which is what fills the sidebar\'s crew half — the sidebar *is* the board since `/board` was cut (pass 4 §1)',
  'prs.list': 'the board beside the Briefy tab — its pull requests section, read again whenever one of this repo\'s tasks moves or speaks (2026-09-24)',
  'goals.list': 'the Deck (^Space) goal rows · the sidebar\'s crew half',
  'goal.recheck': '/recheck',
  'task.switch': 'the row menu\'s switch model and effort: the form\'s CLI, model and effort, then Enter — live on the session where the provider is the same, else at the checkpoint; an agent goes on in another CLI in its own tab, its sign-in or key asked first (rows 50, 113) · /switch',
  'task.offers': 'the row menu\'s switch model and effort: what the switch form offers — the task\'s adapters, or an agent\'s CLIs each with where it stands on a login, with its models and efforts (rows 50, 113) · /switch lists them',
  'task.rename': 'the row menu\'s rename it, ^A ,: the rename box\'s Enter (row 113) · /rename',
  'task.into': 'the board row menu\'s land it on another branch, and the merge box\'s third answer: the branch box\'s Enter (task row 123) · /into',
  'turn.cancel': 'Esc · ^C while a turn runs',
  'chat.clear': 'clear from the / menu, then Enter — the client empties the room itself, and the daemon starts a new conversation (task row 104)',
  'chat.list': 'chats from the / menu, then Enter — the dialog lists the folder’s chats, and its last row Enter shows older ones',
  'chat.open': 'chats from the / menu, then Enter on a chat — the conversation goes on in that chat',
  'turn.steer': 'Enter on the composer while Briefy answers: the line goes into that answer where the front can take it, else it waits in the queue; its `ref` comes back on `turn.steered` (task row 81)',
  'turn.unsteer': '↑ on an empty composer with lines waiting (Esc stops the answer): the last of them, back in the composer, is taken back from the answer that had not read it yet',
  'action.get': '`briefy say --request-id <id>` from a shell: a script asks what became of the line it named (front-door E1) — never a developer action in the room',
  'study.get': 'a script\'s read of the study numbers as versioned data, over the socket (front-door E6) — never a developer action in the room, which says them in words with `/study`',
  'action.list': 'a script\'s own page of the lines it named, over the socket (docs/sdk.md, front-door E1) — never a developer action in the room',
  'turn.join': 'the client itself, when its socket closed while a line answered: the socket that comes back asks for that line\'s answer by its ref, never sends the line again — never a developer action',
  'repo.files': '@path · the Deck (^Space) · ⌥E',
  'chat.usage': 'm on the usage card: this chat by model',
  'transcript.tail': 'the work pane itself: filled on connect and scrolled with the wheel',
  'task.tell': '/tell',
  'decision.reverse': '^Z on an answer briefy gave a worker instead of asking you · /decisions lists every one of them',
  'line.undo': '^Z after a line you sent filed work: its one confirm names the line, and every task it filed stops (the owner, 2026-11-30)',
  'chat.unedit': '^Z after the chat changed a file itself (task row 99): the file as it was before the turn, or the one the chat made removed, after a card that says so',
  'chat.unrun': '^Z after a line the chat ran with an undo snapshot instead of a card: the project as it was before the line, after a card that says so',
  'task.screen': 'a pane on a worker — click its row in the sidebar\'s crew, or ^A a to attach: the vendor\'s real terminal once one is open, fetched when the pane opens and on every screen event',
  'task.frame': 'the same attached pane, kept current: on every screen event only the rows that changed come back (rooms task row 1) — never a developer action',
  'task.attach': '^A a on a worker pane: the vendor\'s own terminal opens on that worker\'s session, in the pane it was drawn in',
  'task.detach': '^Q while attached (Esc is the program\'s own): the terminal closes and the pane goes back to Briefy\'s rendering of the worker — a room\'s stays open, running, for ^A a',
  'room.bring': '/drive <cli> resume, the conversation picked from its list: the agent opens on a copy of it',
  'task.room': '/room <cli> in the composer: your own CLI opens in a room of its own and the keys go to it (rooms task row 4); or `+` on the tab strip, a room chip, Enter (2026-10-01)',
  'room.clis': '`+` on the tab strip, Enter on a room chip: the form’s chips are the CLIs a room opens on here (2026-10-01)',
  'room.signed': 'l on Briefy’s empty line over your agent whose CLI shows its login screen — the bar says ctrl+q l: its CLI’s own login runs, then the agent opens again on it (2026-10-05)',
  'task.keys': 'typing while attached (S8) to a worker with a terminal: every key goes to it · ^Q detaches',
  'task.resize': 'the cockpit sizes the worker\'s terminal to its pane, on attach and whenever the pane changes — never a developer action',
  'daemon.update': 'briefy finding an older daemon while agents work: it restarts at their next safe point and they carry on (task row 128) — never a developer action',
  'draft.begun': 'the first character of a line in the composer: an agent is warmed for the task it may file (task row 128) — never a developer action',
  // T20: keyboard resize is the first path; the grip is the second, not a reason to widen the predicate.
  'cockpit.sizes': '^A then r for resize mode, then ←→↑↓ to move the nearest edge · = puts every edge back · or drag a border',
  'task.pause': '/pause · a drag onto queued',
  'task.kill': '/kill · a drag onto failed',
  'task.first': '/first',
  'memory.why': '/why · the S3 screen',
  'memory.list': '/memory · ⌥C',
  'memory.forget': '/forget',
  // Pass 4 §2: revoke is d in the memory modal, not another command.
  'grants.list': '/memory',
  'grant.revoke': 'd on a grant in /memory',
  'checks.get': '/checks',
  // Settings dialog, 2026-10-01: connect/change reads and choices use the same surface.
  'settings.get': '/settings · ^A s · ≡ settings at the foot of the sidebar — read on connect and again on every change',
  'settings.set': '/settings · ^A s · ≡ settings at the foot of the sidebar, then ←→ or a click on a choice',
  'ownwork.set': '/settings own-work sandbox|no-sandbox|default · Your own work on the Work tab of the settings',
  'ownwork.get': 'never a developer action: `briefy doctor` asks it, to say where your own work runs as the running daemon holds it; in the room `/settings own-work` says it',
  'command.options': '/forget · /every · /replay — actual saved choices for guided commands',
  'command.preview': '/publish · /export · /drop — read action targets and effects before continuing',
  'schedule.preview': '/every — next run and time zone before adding a schedule',
  'task.review': '/review · ⌥R',
  'task.pin': '/pin',
  'profile.get': 'Shift+Tab · /mode',
  'profile.set': 'Shift+Tab · /mode',
  'profile.confirm': 'Shift+Tab, then ↵ on full-auto: the dial moves and the switch is taken in one act, with no card — the only way shadow ends',
  'task.timeline': 'a pane on a worker — click its row in the sidebar\'s crew, or ^A 1-9 to its tab: its calls read back from the store when the pane opens (2026-09-25)',
  'task.hunks': '^G on a worker: the review pane, which walks them',
  'task.conflicts': 'the merge card of a finished task: the files its merge would conflict in, and what /merge would then do',
  'task.reject': '^G on a worker, then r on a hunk: it comes back as a commit of yours',
  // Pass 4 §1 / S155: dismiss keeps its typed command as well as the finding's x.
  'task.dismiss': '^G on a worker, then x on a finding, and the reason in the composer · /dismiss, typed (S155)',
  // Row 20: removal only, with the task itself still kept.
  'task.remove': '/remove · ^A X on the selected row · right-click a worker row, then `remove from the crew`',
  'memory.restore': '^Z after /forget',
  'repo.restore': '^Z after /repo archive or /repo remove: the row comes back in the sidebar',
  'repo.renew.undo': '^Z after the room says a folder holds a new project and the old one\'s tasks and notes were set aside (renew.ts): they come back to this folder',
  'task.resume': '/resume · a drag onto working',
  'task.events': '/trace',
  'rules.write': 'the daemon writes a worktree its rules — never a developer action',
  undo: '^Z',
  'repo.state': 'the banner, read on connect and again as tasks land',
  'plan.file': '^G with nothing selected',
  'rules.export': '/export',
  'question.answer': 'y a n · 1-9 · v e on a card',
  'question.why': 'never a developer action: `briefy say --wait` asks it of a card that comes down with no key pressed, and says why it closed in the daemon\'s own words',
  'repo.read': 'the files screen preview (⌥E · → on a Deck file)',
  'repos.list': 'the sidebar\'s repos half — every repo at once, and a click on a row moves the session there',
  'folders.list': '/repo add, which offers the folders it knows',
  'daemon.held': 'never a developer action: `briefy stop` and `briefy restart` ask it, and the client on connect where the daemon runs older code, to name what a stop would cut',
  'daemon.timers': 'never a developer action: `briefy stop` and `briefy restart` ask it, as the daemon stops, to name the chats’ reminders still to come',
  // 2026-11-24: starting a project and seeing a task's pictures are the phone's; the desk adds a folder with /repo add.
  'project.roots': 'never a developer action: the phone asks it when you start a project there, for the places one may go',
  'project.create': 'never a developer action: the phone sends it with the name you typed there; at the desk a folder joins with /repo add',
  'task.image': 'never a developer action: the phone asks it for a picture a task\'s thread names, since it has no disk here',
  'task.session': 'never a developer action: the phone reads an agent\'s conversation as it goes; at the desk its own terminal shows it',
  'phone.remove': '/settings, a registered phone under Connections, whose ↵ removes it',
  'browser.pair': '/browser pair · `briefy browser pair` from the shell: the extension\'s state, or the one step that loads it',
  'browser.key': 'never a developer action: the browser runs `briefy browser host` for the extension, and that asks it — the port and the token (T33)',
  // Task row 106: the shell owns the account steps; /chatgpt explains them.
  'chatgpt.host': 'never a developer action: `briefy login chatgpt` asks it before it opens OpenAI\'s page — this host\'s id, kept for good',
  'chatgpt.keep': 'never a developer action: `briefy login chatgpt` hands the daemon what OpenAI answered, to keep sealed',
  'chatgpt.signOut': '`briefy login chatgpt --sign-out` from the shell, as /chatgpt says',
  'repo.attach': 'briefy, in a repo: the client attaches on connect',
  'tour.offer': 'briefy on a first run: the client asks once on connect, and the welcome card goes up (task row 54)',
  'tour.start': 'Enter on the welcome card, or tour from the / menu — the client answers it itself',
  'tour.end': 'Esc in the dry run',
  'tour.skip': 'Esc on the welcome card',
  'task.diff': '/diff',
  'task.merge': '/merge · a drag onto done',
  'task.pr': '/pr',
  'task.report': '/report',
  'task.findings': '/report, the findings under it — what the review said, which no board row carries',
  'task.cost': '/report, the cost line and its split by leg — `tester $0.78 · builder $0.24`',
  'task.drop': '/drop',
  'task.revert': '^Z after /merge',
};
const CONSOLE_WAS: Readonly<Record<string, string>> = {
  'the agents tab': 'the sidebar\'s crew half — every worker, always on screen',
  'the board with drag-and-drop': 'the sidebar\'s crew half, and a drag between groups (E35)',
  'the graph': 'the sidebar\'s crew half — every goal and its tasks, terminal-native',
  'the timeline': '/trace — the task replayed from the store, in order, with its costs',
  'tell · pause · stop · switch on a task': '/tell /pause /kill · s on the row switches the model',
  'diff · report · merge · pr on a task': '/diff · /report · /merge · /pr',
  'a phone on the LAN': 'the relay (M14) — a browser on another machine was the console\'s one remaining reason',
};
const COMMAND = /\/[a-z]+/gu;
const CHORD = /(\^[A-Z]|⌥[A-Z]|Esc [a-z]|Shift\+Tab|Esc|Enter|Space|→|←|^[a-z] on|\b[a-z] on |\b[a-z] in |digit|y a n|1-9)/u;
const reachable = (path: string): boolean => {
  if (/never a developer action|on connect/u.test(path) || /the sidebar's (repos|crew) half|the work pane itself|the board beside the Briefy tab/u.test(path)) return true;
  const commands = path.match(COMMAND) ?? [];
  const chords = [...path.matchAll(/\^[A-Z]|⌥[A-Z]|Shift\+Tab|\^Z/gu)].map((m) => m[0]);
  const letters = [...path.matchAll(/\b([a-z]) on (a task row|the (tasks|worker) screen)/gu)];
  const letterKnown = (letter: string, where: string): boolean => where === 'a task row'
    ? BINDINGS.some((b) => b.keys === '^T' && b.action.includes(` ${letter} `))
    : BINDINGS.some((b) => b.when === where && b.keys.split(/\s*·\s*| /u).includes(letter));
  return (commands.length > 0 || CHORD.test(path))
    && commands.every((name) => COMMANDS.some((c) => c.name === name))
    && chords.every((chord) => BINDINGS.some((b) => b.keys.includes(chord)))
    && letters.every((m) => letterKnown(m[1] ?? '', m[3] ?? m[2] ?? ''));
};

describe('E59 — surface completeness (M13.8)', () => {
  it('e59-01 — live methods, terminal paths and SDK agree both ways', async () => {
    const front = await bootScripted(quietWorker(), await tempRepo());
    try {
      const methods = [...handlersFor(front).handlers.keys(), ...DAEMON_METHODS];
      expect(new Set(methods)).toEqual(new Set(Object.keys(PATHS)));
      for (const method of methods) expect(reachable(PATHS[method] ?? ''), `${method} → ${PATHS[method] ?? 'NO TERMINAL PATH'}`).toBe(true);
      const doc = readFileSync(new URL('../../docs/sdk.md', import.meta.url), 'utf8');
      const listed = doc.split('\n').filter((line) => line.startsWith('| `')).flatMap((line) => [...(line.split(' | ')[0] ?? '').matchAll(/`([a-z][a-zA-Z.]*)`/gu)].map((m) => m[1] ?? ''));
      expect(new Set(listed)).toEqual(new Set(methods));
    } finally {
      await front.stop();
    }
  });
  it.each(Object.entries(CONSOLE_WAS))('e59-01 — console: %s', (_was, now) => {
    expect(reachable(now) || now.includes('relay'), now).toBe(true);
  });
});

type Table = { readonly repo: string; readonly call: (method: string, params?: unknown) => Promise<Result<unknown, string>>; readonly stop: () => Promise<void> };

/** One attachment's handlers, driven the way the socket drives them: by name, with the params off the wire. */
/** A front booted on `cwd`, its store in memory. */
const frontOn = async (cwd: string): Promise<Booted> => {
  const r = await bootFront({ cwd, db: ':memory:', auth: NO_AUTH, preferred: null });
  return r.ok ? r.value : Promise.reject(new Error(r.error));
};

const tableAt = async (cwd: string): Promise<Table> => {
  const front = await frontOn(cwd);
  const { handlers } = handlersFor(front);
  return { repo: front.repo, call: (method, params) => handlers.get(method)?.(params) ?? Promise.resolve(err(`unknown method: ${method}`)), stop: front.stop };
};

/** A daemon on `cwd`, its store in memory and its pool cold, whose one adapter's workers idle on these models. */
const idleOn = (cwd: string, models: readonly string[]): Promise<Booted> =>
  mustBoot({ cwd, db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, adapters: [adapterOf(() => async function* idle(): AsyncGenerator<WorkerEvent> {
    yield await Promise.resolve(reportWith('nothing', []));
  }, capabilityNamed(ONE, 'plan', [...models]))] });

const errorOf = (r: Result<unknown, string>): string => (r.ok ? '' : r.error);

describe('the daemon’s front tool door', () => {
  it('binds warm worker tools to one task, revokes release and rejects other owners and folders', async () => {
    const tools = [{ name: 'browser', description: 'Task browser', inputSchema: { type: 'object' } }];
    const dispatch = vi.fn(() => Promise.resolve(ok('task image')));
    const workerTools = createToolBridge('/repo');
    const lease = workerTools.register(tools, dispatch);
    const front = createFrontTools({ folder: '/repo', tools: [], dispatch: vi.fn(() => Promise.resolve(err('no front tools'))), turn: () => null });
    const handler = frontToolsHandler({ front, workerTools });
    const list = { action: 'list', owner: lease.owner };
    const read = async () => {
      const r = await handler(list);
      if (!r.ok) throw new Error(r.error);
      return frontToolsResult.parse(r.value);
    };
    expect(await read()).toEqual({ tools, turn: null, mcpResults: true, news: true });
    lease.bind('task-a');
    const { turn } = await read();
    if (turn === null) throw new Error('task lease has no token');
    const call = { action: 'call', owner: lease.owner, turn, name: 'browser', input: { action: 'screenshot' } };
    expect(await handler(call)).toEqual(ok('task image'));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('browser', { action: 'screenshot' });
    for (const owner of [undefined, 'b'.repeat(64)]) expect((await handler({ ...call, owner })).ok).toBe(false);
    const other = frontToolsHandler({ front, workerTools: createToolBridge('/other') });
    expect((await other(call)).ok).toBe(false);
    lease.bind('task-a');
    expect((await read()).turn).toBe(turn);
    expect(() => { lease.bind('task-b'); }).toThrow('cannot move to another task');
    expect((await handler(call)).ok).toBe(false);
    expect(() => { lease.bind('task-a'); }).toThrow('lease has ended');
    const next = workerTools.register(tools, dispatch);
    next.bind('task-b');
    next.close();
    expect((await handler({ ...call, owner: next.owner })).ok).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('forwards the call with its signal (present: %s)', async (signalled) => {
    const signal = signalled ? new AbortController().signal : undefined;
    const front = {
      tools: vi.fn(() => ({ tools: [], turn: null })),
      callTool: vi.fn(() => Promise.resolve(err('turn refused'))),
    };
    const handler = frontToolsHandler({ front });
    expect(await handler({ action: 'list' })).toEqual(ok({ tools: [], turn: null, news: true }));
    expect(front.tools).toHaveBeenCalledTimes(1);
    const call = { action: 'call', turn: 'owner', name: 'board', input: {} };
    expect(await handler({ ...call, answer: 'y' })).toEqual(err('front.tools needs {action: list} or {action: call, turn, name, input}'));
    for (const params of [
      { repo: '/attached', ...call, answer: 'y' },
      { repo: '/attached', ...call, turn: '' },
      { repo: '/attached', ...call, name: '' },
      { repo: '/attached', action: 'call', turn: 'owner', name: 'board' },
      { repo: '/attached', action: 'list', owner: 'guess' },
      { repo: '/attached', ...call, owner: 'guess' },
    ]) expect(await handler(params)).toEqual(err('front.tools needs {action: list} or {action: call, turn, name, input}'));
    const caller = new AbortController();
    caller.abort();
    expect(await handler(call, caller.signal)).toEqual(err('the caller has gone'));
    expect(front.callTool).toHaveBeenCalledTimes(0);
    expect(await handler(call, signal)).toEqual(err('turn refused'));
    expect(front.callTool).toHaveBeenCalledExactlyOnceWith(call, signal);
  });

  it.each(['list', 'call'] as const)('answers a repo-stamped %s without forwarding the envelope', async (action) => {
    const owner = 'a'.repeat(64);
    const listed = { tools: [{ name: 'board', description: 'Show the board', inputSchema: { type: 'object' } }], turn: 't1' };
    const front = {
      tools: vi.fn(() => listed),
      callTool: vi.fn(() => Promise.resolve(ok({ rows: [] }))),
    };
    const handler = frontToolsHandler({ front });
    const call = { action: 'call', owner, turn: 't1', name: 'board', input: { repo: 'tool argument', answer: 'y' } };
    const params = action === 'list' ? { action, owner } : call;
    expect(await handler({ repo: '/attached', ...params })).toEqual(ok(action === 'list' ? { ...listed, news: true } : { rows: [] }));
    if (action === 'list') {
      expect(front.tools).toHaveBeenCalledExactlyOnceWith(owner);
      expect(front.callTool).toHaveBeenCalledTimes(0);
    } else {
      expect(front.callTool.mock.calls).toStrictEqual([[call, undefined]]);
      expect(front.tools).toHaveBeenCalledTimes(0);
    }
  });
});

describe('the person’s own terminal, connected', () => {
  it('has their session opened ahead of its first line, and no other connection does', async () => {
    const b = await frontOn(await tempDir()), expects = vi.spyOn(b.front, 'expects').mockReturnValue(undefined);
    const list = handlersFor(b).handlers.get('front.list'), opened: number[] = [];
    for (const who of ['window', 'child', 'program', 'here'] as const) {
      await list?.({}, undefined, () => Promise.resolve(who));
      await Promise.resolve();
      opened.push(expects.mock.calls.length);
    }
    expect(opened).toEqual([0, 0, 0, 1]);
    await b.stop();
  });

  it('is the one that sets where the user’s own work runs, and is told so by what the settings read', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), own = (who?: Who): Asked | undefined => (who === undefined ? undefined : () => Promise.resolve(who));
    const set = (who?: Who, to: 'sandbox' | null = 'sandbox'): unknown => handlers.get('ownwork.set')?.({ own: to }, undefined, own(who));
    for (const who of ['window', 'child', 'program', undefined] as const) {
      for (const to of ['sandbox', null] as const) expect(await set(who, to), String(who)).toEqual(err(OWN_WORK_HERE));
      expect(await handlers.get('settings.get')?.({}, undefined, own(who)), String(who)).toMatchObject({ value: { ownWork: { held: null, sets: false } } });
    }
    // A settings line is nobody's own, and a change to the settings carries no such key.
    expect(await handlers.get('settings.set')?.({ line: '/settings own-work sandbox' }, undefined, own('here'))).toEqual(err(OWN_WORK_HERE));
    await handlers.get('settings.set')?.({ setting: { ownWork: 'sandbox' } }, undefined, own('here'));
    expect(settingIn('ownWork', '')).toBeNull();
    expect(await set('here')).toMatchObject({ ok: true });
    expect(await handlers.get('settings.get')?.({}, undefined, own('here'))).toMatchObject({ value: { ownWork: { held: { value: 'sandbox', here: false }, sets: true } } });
    expect(await set('here', null)).toMatchObject({ ok: true });
    expect(settingIn('ownWork', '')).toBeNull();
    await b.stop();
    await config.writeConfig(paths.config, { prefer: {} });
    holdSettings({});
  });

  it('begins no merge of a phone cut off while it waited for the repo, and leaves one asked for here to its turn', async () => {
    const b = await frontOn(await tempRepo()), merge = handlersFor(b).handlers.get('task.merge'), phone = new AbortController();
    const task = b.store.addTask('add it', 'implement'), at = { taskId: task.ok ? task.value : '' };
    const before = Promise.withResolvers<undefined>(), turn = oneAtATime(b.repo, () => before.promise);
    const theirs = merge?.(at, phone.signal), own = merge?.(at, phone.signal, () => Promise.resolve('window'));
    phone.abort();
    before.resolve(undefined);
    await turn;
    expect(await theirs).toEqual(err(CUT_OFF));
    expect(await own).not.toEqual(err(CUT_OFF));
    await b.stop();
  });

  it('leaves with a card’s answer whether the phone that gave it was cut off since', async () => {
    const b = await frontOn(await tempDir()), answer = handlersFor(b).handlers.get('question.answer'), phone = new AbortController(), offs: (Off | undefined)[] = [];
    for (const who of [undefined, (): Promise<Who> => Promise.resolve('window')]) {
      const answered = b.asker.ask('land it?', ['y', 'n'], { answeredOff: (off) => { offs.push(off); } });
      await answer?.({ questionId: b.asker.pending()[0]?.questionId, answer: 'y' }, phone.signal, who);
      await answered;
    }
    phone.abort();
    expect(offs.map((off) => off?.())).toEqual([CUT_OFF, null]);
    await b.stop();
  });

  it('sent as a list is refused by a card that takes one, and elsewhere is what every check reads', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b);
    const send = (params: Record<string, unknown>): unknown => handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, ...params }, undefined, () => Promise.resolve('window'));
    const asked = b.asker.ask('push?', ['allow', 'always', 'deny'], { kind: 'permission' });
    for (const [answer, picked] of [['deny', ['allow']], ['deny', ['always']], ['allow', ['allow']], ['deny', ['allow', 'deny']]] as const) {
      expect(await send({ answer, picked })).toEqual(err(NOT_SEVERAL));
      expect(b.asker.pending()).toHaveLength(1);
    }
    expect(await send({ answer: 'deny' })).toEqual(ok(true));
    expect(await asked).toBe('deny');
    // Where several are taken, the list is the answer, whatever the text beside it says.
    const several = b.asker.ask('which checks?', ['lint', 'types'], { kind: 'question', several: true });
    expect(await send({ answer: 'types', picked: ['lint'] })).toEqual(ok(true));
    expect(await several).toBe('lint');
    await b.stop();
  });

  it('takes an answer a phone was shown as the option it is, where the option holds a key the terminal names', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), shown: unknown[] = [];
    b.bus.subscribe((e) => { if (e.type === 'question.asked') shown.push(phoneWords(e)); });
    const options = ['stop it with ^Q', '/merge 3 lands it on main'];
    const asked = b.asker.ask('which?', options, { kind: 'question' });
    await vi.waitFor(() => { expect(shown).toHaveLength(1); });
    const [card] = shown;
    expect(card).toMatchObject({ text: 'which?', options });
    const sent = isObject(card) && Array.isArray(card['options']) ? String(card['options'][0]) : '';
    expect(await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer: sent })).toEqual(ok(true));
    expect(await asked).toBe(options[0]);
    await b.stop();
  });

  it('is the one place an answer is told to have been given at, and one from another window or program is taken too', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), told: string[] = [];
    for (const who of ['window', 'program', 'here'] as const) {
      const answered = b.asker.ask('keep them?', ['y', 'n'], { answeredHere: () => { told.push(who); } });
      await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer: 'y' }, undefined, () => Promise.resolve(who));
      expect(await answered).toBe('y');
    }
    expect(told).toEqual(['here']);
    await b.stop();
  });

  it('is input for the user’s own work only on a prompt its worker reads, one picked too', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), marked: string[] = [];
    vi.spyOn(b.front, 'ownContext').mockReturnValue(true);
    vi.spyOn(b.store, 'heardOthers').mockImplementation((id) => { marked.push(id); return ok(undefined); });
    for (const [taskId, who, extra] of [['1', 'window', {}], ['2', 'window', { toWorker: true }], ['3', 'here', { toWorker: true }]] as const) {
      const answered = b.asker.ask('which?', ['a', 'b'], { taskId, kind: 'question', ...extra });
      expect(await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer: 'a' }, undefined, () => Promise.resolve(who))).toEqual(ok(true));
      expect(await answered).toBe('a');
    }
    expect(marked).toEqual(['2']);
    await b.stop();
  });

  it('is the one whose words leave a task the person’s alone, said to it or typed on its card', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b);
    vi.spyOn(b.tasks, 'tell').mockReturnValue(ok('told'));
    vi.spyOn(b.tasks, 'keys').mockReturnValue(ok('typed'));
    const marked: string[] = [];
    vi.spyOn(b.store, 'heardOthers').mockImplementation((id) => { marked.push(id); return ok(undefined); });
    const said = async (who: 'here' | 'window' | 'program', n: string): Promise<void> => {
      const as = (): Promise<typeof who> => Promise.resolve(who);
      await handlers.get('task.tell')?.({ taskId: `1${n}`, text: 'words' }, undefined, as);
      await handlers.get('task.keys')?.({ taskId: `2${n}`, bytes: 'words' }, undefined, as);
      // One of the card's own answers, picked, is nobody's words; what is typed there is.
      for (const [task, answer] of [['4', 'a'], ['3', 'neither']] as const) {
        const answered = b.asker.ask('which?', ['a', 'b'], { taskId: `${task}${n}` });
        await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer }, undefined, as);
        await answered;
      }
    };
    await said('here', '0');
    expect(marked).toEqual([]);
    await said('window', '1');
    await said('program', '2');
    expect(marked).toEqual(['11', '21', '31', '12', '22', '32']);
    // Words that were refused reached nobody.
    vi.mocked(b.tasks.tell).mockReturnValue(err('it has ended'));
    expect([await handlers.get('task.tell')?.({ taskId: '1', text: 'words' }), marked.length]).toEqual([err('it has ended'), 6]);
    await b.stop();
  });

  it('keeps a line’s pictures up to its socket’s cap from a window of Briefy’s, and up to the relay’s from any other caller', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), ran: string[] = [];
    vi.spyOn(b.front, 'run').mockImplementation((line) => { ran.push(line); return Promise.resolve(err('ran')); });
    // Over the relay's cap and under the socket's: a PNG by its first bytes.
    const big = { mediaType: 'image/png' as const, data: `iVBORw0KGgo${'A'.repeat(SENT_PICTURE_CHARS)}` };
    const kept = (): readonly string[] => (existsSync(join(paths.home, 'drops')) ? readdirSync(join(paths.home, 'drops')).filter((f) => SENT_NAME.test(f)) : []);
    const run = (params: Record<string, unknown>, who?: Who): unknown => handlers.get('turn.run')?.({ input: 'look', ...params }, undefined, who === undefined ? undefined : () => Promise.resolve(who));
    // The side panel is seated by the daemon itself, so it is a window of Briefy's.
    expect(whoOf({ client: PANEL_CLIENT }, 'self')).toBe('window');
    expect(await run({ images: [big] }, 'window')).toEqual(err('ran'));
    expect([ran.length, kept().length]).toEqual([1, 1]);
    expect(ran[0]).toMatch(new RegExp(`^look @\\S+/drops/${kept()[0] ?? ''}$`, 'u'));
    const tooLarge = err(PICTURES_TOO_LARGE);
    // A relayed line, a program on this machine, and a window past its socket's cap: refused as before, nothing kept or run.
    // Refused before any turn begins: the bus never says it, so the client that sent the line does.
    expect(saidOnTheBus('turn.run', PICTURES_TOO_LARGE)).toBe(false);
    expect(await run({ images: [big], door: 'remote' })).toEqual(tooLarge);
    expect(await run({ images: [big] }, 'program')).toEqual(tooLarge);
    expect(await run({ images: [{ ...big, data: `iVBORw0KGgo${'A'.repeat(LOCAL_PICTURE_CHARS)}` }] }, 'window')).toEqual(tooLarge);
    expect([ran.length, kept().length]).toEqual([1, 1]);
    await b.stop();
  });

  it('is the one place an open agent’s prompt is answered at: an option picked elsewhere moves nothing, one that is input for its worker too, and text typed there moves the agent, takes the prompt down and is given to the one after it', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), moved: string[] = [], over = new AbortController();
    vi.spyOn(b.front, 'heard').mockReturnValue((id, then) => { moved.push(id); over.abort(); return then(); });
    vi.spyOn(b.front, 'ownContext').mockReturnValue(true);
    const tell = vi.spyOn(b.tasks, 'tell').mockReturnValue(ok('told'));
    const said = b.asker.ask('run: ls', ['allow', 'always', 'deny'], { taskId: '7', kind: 'permission', here: true, toWorker: true, signal: over.signal, stopsWithTask: true }), questionId = b.asker.pending()[0]?.questionId;
    const answers = (answer: string): unknown => handlers.get('question.answer')?.({ questionId, answer }, undefined, () => Promise.resolve('window'));
    for (const option of ['allow', 'always', 'deny', 'y', 'a', 'n', '1']) expect(await answers(option)).toEqual(err('this card is for Briefy’s own terminal window on this machine, because what asks runs as you, with no sandbox: answer it there. It is still waiting'));
    expect([moved, b.asker.pending().length]).toEqual([[], 1]);
    expect(tell).not.toHaveBeenCalled();
    expect(await answers('use pnpm instead')).toEqual(ok('#7 is starting again in the sandbox with your text'));
    expect([moved, b.asker.pending(), tell.mock.calls]).toEqual([['7'], [], [['7', 'use pnpm instead']]]);
    expect(['allow', 'deny', 'use pnpm instead']).not.toContain(await said);
    await b.stop();
  });

  /** A card of a worker that runs as the user, and one any client may answer. */
  const asksTwice = (b: Awaited<ReturnType<typeof frontOn>>): void => {
    void b.asker.ask('run: ls', ['allow', 'deny'], { taskId: '7', kind: 'permission', here: true });
    void b.asker.ask('which one?', ['staging', 'production'], { taskId: '7' });
  };

  it('is marked as this machine’s, in the event every door hears and in the cards that wait, and no other card is', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), heard: unknown[] = [];
    b.bus.subscribe((e) => { if (e.type === 'question.asked') heard.push(e.here); });
    asksTwice(b);
    const status = await handlers.get('status')?.(undefined);
    expect([heard, status?.ok === true ? statusResult.parse(status.value).pending.map((q) => q.here) : null]).toEqual([[true, undefined], [true, undefined]]);
    await b.stop();
  });

  it('takes only an option of that very prompt as a pick: one of another prompt is text', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), moved: string[] = [];
    vi.spyOn(b.front, 'heard').mockReturnValue((id, then) => { moved.push(id); return then(); });
    asksTwice(b);
    const questionId = b.asker.pending().find((q) => q.options.includes('allow'))?.questionId;
    const answers = (answer: string): unknown => handlers.get('question.answer')?.({ questionId, answer }, undefined, () => Promise.resolve('window'));
    expect([await answers('deny'), moved]).toEqual([expect.objectContaining({ ok: false }), []]);
    expect([await answers('staging'), moved]).toEqual([expect.objectContaining({ ok: false }), ['7']]);
    await b.stop();
  });

  it('is told why where the agent that starts again takes no text', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), over = new AbortController();
    vi.spyOn(b.front, 'heard').mockReturnValue((_id, then) => { over.abort(); return then(); });
    vi.spyOn(b.tasks, 'tell').mockReturnValue(err('its CLI reads no words when it opens again'));
    void b.asker.ask('run: ls', ['allow', 'deny'], { taskId: '7', kind: 'permission', here: true, signal: over.signal });
    expect(await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer: 'use pnpm' })).toEqual(err('its CLI reads no words when it opens again'));
    await b.stop();
  });

  it('leaves an open agent’s prompt waiting where words typed elsewhere moved nothing', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), over = new AbortController();
    void b.asker.ask('run: ls', ['allow', 'deny'], { taskId: '7', here: true, signal: over.signal });
    const said = await handlers.get('question.answer')?.({ questionId: b.asker.pending()[0]?.questionId, answer: 'yes, go on' }, undefined, () => Promise.resolve('program'));
    expect([said?.ok, b.asker.pending().length]).toEqual([false, 1]);
    over.abort();
    await b.stop();
  });

  it('is the one whose taken back answer or hunk leaves a task the person’s alone, and a resume with no words leaves it so for anybody', async () => {
    const b = await frontOn(await tempDir()), { handlers } = handlersFor(b), coming: string[] = [];
    vi.spyOn(b.store, 'othersComing').mockImplementation((id) => { coming.push(id); return ok(undefined); });
    vi.spyOn(b.tasks, 'resume').mockResolvedValue(ok('resumed'));
    for (const who of ['here', 'program'] as const) {
      const as = (): Promise<typeof who> => Promise.resolve(who);
      await handlers.get('decision.reverse')?.({ taskId: '1' }, undefined, as);
      await handlers.get('task.reject')?.({ taskId: '2', file: 'a.ts', lines: ['+a'] }, undefined, as);
      await handlers.get('task.resume')?.({ taskId: '3' }, undefined, as);
    }
    expect(coming).toEqual(['1', '2']);
    await b.stop();
  });

  it('is the one whose name for a task leaves it the person’s alone, and a name that was refused leaves it as it was', async () => {
    const b = await frontOn(await tempRepo()), { handlers } = handlersFor(b), marked: string[] = [];
    vi.spyOn(b.store, 'heardOthers').mockImplementation((id) => { marked.push(id); return ok(undefined); });
    const filed = b.store.addTask('fix the flaky timer test', 'implement'), taskId = filed.ok ? filed.value : '';
    const seen: number[] = [];
    for (const [who, name] of [['here', 'mine'], ['program', '42'], ['program', 'theirs']] as const) {
      await handlers.get('task.rename')?.({ taskId, name }, undefined, () => Promise.resolve(who));
      seen.push(marked.length);
    }
    expect(seen).toEqual([0, 0, 1]);
    await b.stop();
  });
});

describe('a pick in the picker', () => {
  it('refetches the saved chat choice for this folder and mode, including a bare folder', async () => {
    const b = await frontOn(await tempDir());
    const read = vi.spyOn(config, 'readConfig');
    try {
      const list = handlersFor(b).handlers.get('front.list');
      if (list === undefined) throw new Error('no front.list handler');
      // A folder never set up takes the one chat chosen elsewhere (developer drive, 2026-12-10: a second repo asked
      // "choose who answers" again); repos that chose differently leave it to the card.
      for (const [front, roles, chosen] of [
        [null, { [b.folder]: { front: 'codex-native-thread:cli' } }, true],
        [null, { '/another-repo': { front: 'codex-native-thread:cli' } }, true],
        ['openai-api:test', { '/another-repo': { front: 'codex-native-thread:cli' } }, true],
        [null, { '/one': { front: 'codex-native-thread:cli' }, '/two': { front: 'openai-api:test' } }, false],
        [null, { [b.folder]: {}, '/another-repo': { front: 'codex-native-thread:cli' } }, false],
      ] as const) {
        read.mockResolvedValue({ ...config.DEFAULT_CONFIG, front, roles });
        const listed = await list({});
        if (!listed.ok) throw new Error(listed.error);
        expect(frontListResult.parse(listed.value), `${String(front)}, ${JSON.stringify(roles)}`).toMatchObject({ chosen });
      }
    } finally {
      read.mockRestore();
      await b.stop();
    }
  });

  it('carries asynchronous login/payment facts through RPC, says what pays by them, and changes no row or role', async () => {
    const b = await frontOn(await tempDir());
    const ids = ['codex-native-thread:cli', 'installed-plan:cli', 'acp:cursor', 'acp:copilot'];
    const logins = [
      { signedIn: true, billing: 'api', plan: null },
      { signedIn: true, billing: 'plan', plan: 'max' },
      { signedIn: false, billing: null, plan: null },
      { signedIn: null, billing: null, plan: null },
    ] as const;
    const read = vi.spyOn(config, 'readConfig');
    const rows = vi.spyOn(b.front, 'list').mockReturnValue(ids.map((id, i) => ({ id, model: 'default', short: id, mark: '', quota: 'plan', priced: false, selected: i === 0 })));
    const status = vi.spyOn(b.front, 'loginStatus').mockResolvedValue(Object.fromEntries(logins.map((login, i) => [ids[i] ?? '', login] as const)));
    const roles = vi.spyOn(b.tasks, 'roles').mockReturnValue([{ role: 'worker', model: 'codex-native:default', by: 'chosen for this role', why: '' }]);
    const told: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'models.discovered') told.push(e.type); });
    const list = handlersFor(b).handlers.get('front.list');
    if (list === undefined) throw new Error('no front.list handler');
    try {
      read.mockResolvedValue(config.DEFAULT_CONFIG);
      const listed = await list({});
      if (!listed.ok) throw new Error(listed.error);
      const wire: unknown = JSON.parse(JSON.stringify(listed.value));
      const parsed = frontListResult.parse(wire);
      expect(parsed.fronts.map((f) => f.login)).toEqual(logins);
      // A key's sign-in is a key; one that does not say how it pays, signed out included, is neither a plan nor a key.
      const paid = ['API key', 'plan', 'billing not reported', 'billing not reported'];
      expect(parsed.fronts.map((f) => [f.id, f.selected, f.quota, f.paid])).toEqual(ids.map((id, i) => [id, i === 0, 'plan', paid[i]]));
      expect(parsed.roles).toEqual([{ role: 'worker', model: 'codex-native:default', by: 'chosen for this role', why: '', said: 'you chose it', front: '' }]);
      // One reading at attach and one started behind this open (`keys.ts loginsBehind`); an open never waits on one,
      // even one that never answers.
      expect(status).toHaveBeenCalledTimes(2);
      status.mockReturnValue(new Promise(() => undefined));
      const held = await list({});
      if (!held.ok) throw new Error(held.error);
      expect(frontListResult.parse(held.value).fronts.map((f) => f.login)).toEqual(logins);
      // The reading that said something new was told, so an open picker reads the list again (walk 2, 2026-11-28: the
      // first-run picker kept the marks without words); one that said the same was not.
      expect(told).toEqual(['models.discovered']);
    } finally {
      read.mockRestore(); rows.mockRestore(); status.mockRestore(); roles.mockRestore();
      await b.stop();
    }
  });

  it('lists Codex for tasks beside its chat row, takes a pick of it for a role and leaves the chat, with no restart after the sign-in', async () => {
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, adapters: [{ ...quietWorker(), capability: capabilityNamed('codex', 'plan', ['gpt-a', 'gpt-b']) }] });
    let held = false;
    vi.stubEnv('OPENAI_API_KEY', '');
    useKeyRing({ sealed: () => null, off: () => false, plan: () => held });
    setCatalog({ at: 'today', families: { 'codex-thread': ['gpt-a', 'gpt-b'] } });
    vi.spyOn(config, 'readConfig').mockResolvedValue(config.DEFAULT_CONFIG);
    vi.spyOn(b.front, 'list').mockReturnValue([{ id: 'codex-native-thread:cli', model: 'default', short: 'Codex · installed CLI', mark: '', quota: 'plan', priced: false, selected: true }]);
    vi.spyOn(b.front, 'loginStatus').mockResolvedValue({});
    const chat = b.front.candidate, select = vi.spyOn(b.front, 'select');
    const { handlers } = handlersFor({ ...b, auth: { ...NOTHING_SIGNED_IN, live: true } });
    const listed = async () => {
      const r = await handlers.get('front.list')?.({});
      const list = frontListResult.parse(r?.ok === true ? r.value : null);
      return { rows: list.fronts.map((f) => [f.id, f.taskOnly, f.paid]), on: (role: string) => list.roles.find((r) => r.role === role)?.front };
    };
    try {
      const own = ['codex-native-thread:cli', undefined, 'ChatGPT'];
      expect((await listed()).rows).toEqual([own, ['codex-thread:cli', 'sign-in', 'ChatGPT']]);
      held = true;
      expect((await listed()).rows).toEqual([own, ['codex-thread:cli', 'ready', 'ChatGPT'], ['codex-thread:gpt-a', 'ready', 'ChatGPT'], ['codex-thread:gpt-b', 'ready', 'ChatGPT']]);
      for (const [role, id] of [['worker', 'codex-thread:cli'], ['worker', 'codex-thread:gpt-b'], ['reviewer', 'codex-thread:gpt-a']] as const) {
        expect((await handlers.get('role.set')?.({ role, id }))?.ok, id).toBe(true);
        expect((await listed()).on(role), id).toBe(id);
      }
      expect([b.front.candidate, select.mock.calls]).toEqual([chat, []]);
    } finally {
      vi.restoreAllMocks(); vi.unstubAllEnvs(); useKeyRing(null); setCatalog(EMPTY_CATALOG);
      await b.stop();
    }
  });

  it('refuses a Codex task row sent as the chat’s pick, and one no sign-in runs yet for a role, each with what to do instead', async () => {
    const b = await frontOn(await tempDir());
    vi.stubEnv('OPENAI_API_KEY', '');
    useKeyRing({ sealed: () => null, off: () => false, plan: () => false });
    vi.spyOn(providers, 'candidates').mockReturnValue([{ ...offlineCandidate(), id: 'codex-native-thread:cli', short: 'Codex · installed CLI' }]);
    const chat = b.front.candidate, chosen = vi.spyOn(b.front, 'chooseRole');
    const { handlers } = handlersFor({ ...b, auth: { ...NOTHING_SIGNED_IN, live: true } });
    try {
      const chatWords = err('This Codex row runs tasks. Choose it for the worker or the reviewer; the chat runs on the installed Codex row.');
      expect(await handlers.get('front.select')?.({ id: 'codex-thread:cli' })).toEqual(chatWords);
      expect(await handlers.get('role.set')?.({ role: 'front', id: 'codex-thread:gpt-a' })).toEqual(chatWords);
      const signIn = err('Codex needs a ChatGPT sign-in to run tasks. Type `/chatgpt sign in` in Briefy on this computer, then choose it again.');
      for (const role of ['worker', 'reviewer']) expect(await handlers.get('role.set')?.({ role, id: 'codex-thread:cli' })).toEqual(signIn);
      expect([b.front.candidate, chosen.mock.calls]).toEqual([chat, []]);
    } finally {
      vi.restoreAllMocks(); vi.unstubAllEnvs(); useKeyRing(null);
      await b.stop();
    }
  });

  // §25.79 row 2: a family with one model puts the reviewer on the model that writes, and a pick that
  // leaves it so says it rather than answering with the row alone.
  it('says when it leaves the reviewer on the model that writes', async () => {
    const b = await idleOn(await tempRepo(), ['m-only']);
    const said = await handlersFor(b).handlers.get('role.set')?.({ role: 'worker', id: identityOf(ONE, 'm-only') });
    await b.stop();
    expect(said?.ok === true ? String(said.value) : '').toContain('reviewer runs on');
  });

  // There is no supervisor to choose for. The typed `/role supervisor <model>` said so; the same pick over the wire
  // (a phone, a script) saved a choice nothing reads and answered as if it were set.
  it('refuses a supervisor pick over the wire, as the typed command does', async () => {
    const b = await idleOn(await tempRepo(), ['m-one']);
    const pick = { role: 'supervisor', id: identityOf(ONE, 'm-one') };
    const before = b.tasks.roles().find((r) => r.role === 'supervisor');
    const refused = await handlersFor(b).handlers.get('role.set')?.(pick);
    const after = b.tasks.roles().find((r) => r.role === 'supervisor');
    await b.stop();
    expect(refused).toEqual({ ok: false, error: NO_SUPERVISOR });
    expect(after).toEqual(before);
  });

  // The picker's row and `/role` kept a table of reasons each: a reviewer on a CLI with one model read "never the
  // worker's model" on its row and "reviews itself" in `/role`. The row is sent the reason the role table decided with.
  it.each([[['m-one']], [['m-one', 'm-two']]])('sends every role row the reason `/role` prints for it: %j', async (models) => {
    const b = await idleOn(await tempDir(), models);
    const read = vi.spyOn(config, 'readConfig').mockResolvedValue(config.DEFAULT_CONFIG);
    try {
      expect((await handlersFor(b).handlers.get('role.set')?.({ role: 'worker', id: identityOf(ONE, 'm-one') }))?.ok).toBe(true);
      const listed = await handlersFor(b).handlers.get('front.list')?.({});
      const rows = b.tasks.roles();
      const sent = frontListResult.parse(listed?.ok === true ? listed.value : null).roles;
      expect(sent.map((r) => [r.role, r.said])).toEqual(rows.map((r) => [r.role, reasonOf(r, rows)]));
      for (const r of rows.filter((row) => row.model !== '' && reasonOf(row, rows) !== '')) expect(roleRunsSaid(r, rows)).toContain(` — ${reasonOf(r, rows)}`);
      const reviewer = sent.find((r) => r.role === 'reviewer')?.said ?? '';
      expect(reviewer).toBe(models.length === 1 ? 'the same model as the worker, so it reviews itself — /role reviewer <model> names another' : 'never the writer\'s model');
    } finally {
      read.mockRestore();
      await b.stop();
    }
  });

  // A folder that is not a repo boots no pool, but its role table must not be answered from no adapters at all: every
  // pick for a spawning role would come back `fell back — not installed any more`, the row name no model and the picker
  // light nothing. The machine has the adapter; the folder has no pool — not the same fact.
  it('in a bare folder, a pick for a spawning role is honoured, and every spawning row names a model', async () => {
    const b = await idleOn(await tempDir(), ['m-one', 'm-two']);
    expect(b.repo).toBe('');
    const said = await handlersFor(b).handlers.get('role.set')?.({ role: 'worker', id: identityOf(ONE, 'm-two') });
    const rows = b.tasks.roles();
    await b.stop();
    expect(said?.ok === true ? String(said.value) : '').toBe('worker: m-two — you chose it');
    expect(rows.find((r) => r.role === 'worker')).toMatchObject({ model: identityOf(ONE, 'm-two'), by: 'chosen for this role' });
    // The rows nobody picked answer too — the reviewer on the family's other model, apart from the writer's.
    expect(rows.find((r) => r.role === 'reviewer')?.model).toBe(identityOf(ONE, 'm-one'));
    expect(rows.some((r) => r.by === 'fell back')).toBe(false);
  });
});

describe('a pick made before the folder is a repo', () => {
  // Proof run 12: `/role worker …` in a bare folder was saved under `''` — every bare folder's at once — and the
  // folder's `git init` lost it; every task then ran on the chat's own model while the table had named the pick.
  // Kept by folder, like the dial: the repo the folder becomes still has it, and no other folder ever did.
  it('stays with that folder when it becomes a repo, and reaches no other folder', async () => {
    const adapters = [adapterOf(() => async function* idle(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve(reportWith('nothing', []));
    }, capabilityNamed(ONE, 'plan', ['m-one', 'm-two']))];
    // One daemon's worth of choices, as the attachments of a live daemon share them.
    const folder = await tempDir();
    const o = { db: ':memory:', auth: NO_AUTH, workers: 'cold' as const, preferred: null, adapters };
    const shared = await bootShared({ ...o, cwd: folder });
    if (!shared.ok) throw new Error(shared.error);
    const workerAt = async (cwd: string, pick?: string): Promise<unknown> => {
      const b = await attachRepo(shared.value, { ...o, cwd });
      if (!b.ok) throw new Error(b.error);
      if (pick !== undefined) await handlersFor(b.value).handlers.get('role.set')?.({ role: 'worker', id: pick });
      const row = b.value.tasks.roles().find((r) => r.role === 'worker');
      await b.value.stop();
      return row;
    };
    await workerAt(folder, identityOf(ONE, 'm-two'));
    const elsewhere = await workerAt(await tempDir());
    execFileSync('git', ['-C', folder, 'init', '-q']);
    const kept = await workerAt(folder);
    await shared.value.close();
    expect(kept).toMatchObject({ model: identityOf(ONE, 'm-two'), by: 'chosen for this role' });
    expect(elsewhere).not.toMatchObject({ by: 'chosen for this role' });
  });
});

describe('an attachment that is on no repo', () => {
  it('names the state instead of serving the folder the daemon happened to be started in', async () => {
    const cwd = await tempDir(), t = await tableAt(cwd);
    expect(t.repo).toBe('');
    // `.gitignore` is a real file of the directory this process was started in, and it is what `repo.read`
    // used to hand back from an attachment that had no repo at all — a dotfile of a folder nobody attached to.
    expect(existsSync(join(process.cwd(), '.gitignore'))).toBe(true);
    const read = await t.call('repo.read', { path: '.gitignore' });
    expect(read.ok).toBe(false);
    expect(errorOf(read)).toBe('this folder is not a git repo — /init offers to make it one, or start briefy inside one');
    // The same folder was listed, described as a branch, and would have been written into by `/export`.
    expect(errorOf(await t.call('repo.files'))).toContain('not a git repo');
    expect(errorOf(await t.call('repo.state'))).toContain('not a git repo');
    expect(errorOf(await t.call('rules.export'))).toContain('not a git repo');
    // Typed, and previewed, it says the same words and writes nothing.
    const typed = await t.call('turn.run', { input: '/export' });
    expect(JSON.stringify(typed)).toContain(NOT_A_REPO);
    expect(await t.call('command.preview', { name: '/export' })).toMatchObject({ ok: true, value: { valid: false, text: NOT_A_REPO } });
    expect(existsSync(join(cwd, 'AGENTS.md'))).toBe(false);
    expect(errorOf(await t.call('task.diff', { taskId: '1' }))).toContain('not a git repo');
    await t.stop();
  });
});

describe('an attachment on a repo', () => {
  /** A repo holding `hello.txt`, and a table attached to it. */
  const helloAt = async (): Promise<{ readonly repo: string; readonly t: Awaited<ReturnType<typeof tableAt>> }> => {
    const repo = await tempRepo();
    await writeFile(join(repo, 'hello.txt'), 'hi\n');
    return { repo, t: await tableAt(repo) };
  };

  it('still reads and lists that repo', async () => {
    const { t } = await helloAt();
    expect(t.repo).not.toBe('');
    const files = await t.call('repo.files');
    expect(files.ok && files.value).toContain('hello.txt');
    const read = await t.call('repo.read', { path: 'hello.txt' });
    expect(read.ok && previewResult.parse(read.value).text).toBe('hi\n');
    await t.stop();
  });

  it('answers another call while its files and state are read off the loop, and both as the loop read them', async () => {
    const { repo, t } = await helloAt();
    const done = { files: false, state: false };
    const files = t.call('repo.files').finally(() => {
      done.files = true;
    });
    const state = t.call('repo.state').finally(() => {
      done.state = true;
    });
    // `status` is a call of the loop's own: it is answered while both are still being read, not after them.
    expect((await t.call('status')).ok).toBe(true);
    expect(done).toEqual({ files: false, state: false });
    // As many as `handlers.ts` lists: far more than this repo holds.
    expect(await files).toEqual({ ok: true, value: await listFiles(repo, repo, Number.POSITIVE_INFINITY) });
    expect(await state).toEqual(await repoState(repo));
    await t.stop();
  });

  it('reads its files and state again once a change Briefy made to the repo is said', async () => {
    const repo = await tempRepo();
    const b = await frontOn(repo);
    const { handlers } = handlersFor(b);
    const call = (method: string): Promise<Result<unknown, string>> => handlers.get(method)?.(undefined) ?? Promise.resolve(err(method));
    expect(await call('repo.state')).toEqual(await repoState(repo));
    expect(await call('repo.files')).toEqual({ ok: true, value: await listFiles(repo, repo, Number.POSITIVE_INFINITY) });
    // What a merge put in the checkout, said on the bus: the next answers are the checkout as it is now.
    await writeFile(join(repo, 'landed.txt'), 'merged\n');
    b.bus.emit({ type: 'task.merged', taskId: '1', branch: 'briefy/task-1', files: ['landed.txt'], auto: false });
    const [state, files] = [await call('repo.state'), await call('repo.files')];
    const now = await repoState(repo);
    expect(state).toEqual(now);
    expect(now.ok && now.value.dirty).toContain('landed.txt');
    expect(files.ok && files.value).toContain('landed.txt');
    await b.stop();
  });
});

describe('/export', () => {
  it('writes the repo’s top from a folder below it, typed, previewed or asked by a client', async () => {
    const repo = await tempRepo(), below = join(repo, 'packages', 'app');
    mkdirSync(below, { recursive: true });
    const t = await tableAt(below), at = join(t.repo, 'AGENTS.md');
    const preview = await t.call('command.preview', { name: '/export' });
    expect(JSON.stringify(preview)).toContain(at);
    for (const ask of [() => t.call('turn.run', { input: '/export' }), () => t.call('rules.export')]) {
      expect(JSON.stringify(await ask())).toContain('AGENTS.md');
      expect([existsSync(at), existsSync(join(below, 'AGENTS.md'))]).toEqual([true, false]);
      rmSync(at);
    }
    await t.stop();
  });
});

describe('rules.write', () => {
  it('refuses a symlink planted under the worktrees root, and writes nothing through it', async () => {
    const outside = await tempDir();
    await mkdir(paths.worktrees, { recursive: true });
    const link = join(await mkdtemp(join(paths.worktrees, 'link-')), 'escape');
    await symlink(outside, link);
    const t = await tableAt(await tempRepo());
    const said = await t.call('rules.write', { dir: link });
    expect(said.ok).toBe(false);
    expect(errorOf(said)).toBe(`rules.write only writes under ${paths.worktrees}`);
    expect(existsSync(join(outside, 'AGENTS.md'))).toBe(false);
    await t.stop();
  });

  it('writes the checkout of the user’s own task, or of no work, no rule another sender kept, whoever asks', async () => {
    const { repo, w } = await workedCheckout('feat/own-rules');
    const loose = await workedCheckout('feat/no-task', { repo }), other = await workedCheckout('feat/other-rules', { repo });
    const b = await frontOn(repo);
    try {
      for (const [text, kept] of [['ANOTHER SENDER’S rule', {}], ['THE USER’S rule', { owner: true }]] as const) b.store.insertMemory({ kind: 'rule', text, source: 'turn:t1', repo, ...kept });
      for (const [id, checkout] of [['1', w], ['2', other.w]] as const) { b.store.ensureTask(id, `task ${id}`, 'implement'); b.store.updateTask(id, { worktree: checkout.path }); }
      const { handlers } = handlersFor({ ...b, front: { ...b.front, ownContext: (id) => id === '1' } });
      const wrote = async (dir: string): Promise<readonly boolean[]> => {
        expect((await handlers.get('rules.write')?.({ dir }, undefined, () => Promise.resolve('program')))?.ok).toBe(true);
        const text = await readFile(join(dir, RULES_FILES[0]), 'utf8');
        return ['ANOTHER SENDER’S rule', 'THE USER’S rule'].map((rule) => text.includes(rule));
      };
      expect([await wrote(w.path), await wrote(loose.w.path), await wrote(other.w.path)]).toEqual([[false, true], [false, true], [true, true]]);
    } finally { await b.stop(); }
  });

  it('rewrites rules for the target checkout under the repository’s own name, keeping its own instructions and every feedback line', async () => {
    const repo = await tempRepo();
    await commitFiles(repo, { '.briefy.json': JSON.stringify({ checks: [] }), 'AGENTS.md': 'Keep repository instructions intact.\n' }, 'repository rules');
    // Exercise linked ancestors on every host, including macOS's /tmp -> /private/tmp layout.
    await mkdir(paths.worktrees, { recursive: true });
    await symlink(await mkdtemp(join(paths.worktrees, 'physical-')), worktreeRoot(repo));
    const { w } = await workedCheckout('feat/rewrite-rules', { repo });
    const b = await frontOn(repo);
    try {
      b.store.insertMemory({ kind: 'feedback', text: 'Keep this dismissed wording from the owner.', source: 'turn:owner', repo });
      b.store.insertMemory({ kind: 'feedback', text: 'Dismissed review receipt.', source: 'dismiss:57', repo });
      b.store.ensureTask('1', 'another sender’s work', 'implement');
      b.store.updateTask('1', { worktree: w.path });
      const said = await handlersFor(b).handlers.get('rules.write')?.({ dir: w.path, project: 'another name' });
      expect(said).toEqual(ok(RULES_FILES.map((name) => join(w.path, name))));
      const texts = await Promise.all(RULES_FILES.map((name) => readFile(join(w.path, name), 'utf8')));
      for (const text of texts) {
        expect(text).toContain(`# ${basename(repo)} — rules`);
        expect(text).not.toContain('another name');
        expect(text).toContain('Keep repository instructions intact.');
        expect(text).toContain('Keep this dismissed wording from the owner.');
        expect(text).toContain('Dismissed review receipt.');
      }
    } finally {
      await b.stop();
    }
  });
});

// E7 — the two defects the drive found, one test. The event that says a project left carries the project as
// `path`: `repo` is the **envelope's** stamp and the bus writes it over whatever the payload put there, so with
// the field named `repo` `^Z` restored the repo the line was typed in — which had not gone anywhere — while
// saying it had restored the one that had. `repo.restore` takes `{path}` for the neighbouring reason: the wire
// picks an attachment by `params.repo` (`serve.ts repoOf`), so a call *about* another repo was routed to an
// attachment that does not exist and answered "no repo attached at …".
describe('^Z after a project has left briefy', () => {
  it('puts back the project that left, never the one the line was typed in', async () => {
    const here = await tempRepo();
    const left = await tempRepo();
    const booted = await bootFront({ cwd: here, db: ':memory:', auth: NO_AUTH, preferred: null });
    if (!booted.ok) throw new Error(booted.error);
    const { elsewhere, bus, repo } = booted.value;
    const { handlers } = handlersFor(booted.value);
    const known = (): readonly string[] => {
      const rows = elsewhere.known();
      return rows.ok ? rows.value.map((r) => r.repo) : [];
    };
    // Two repos the daemon knows: the one this attachment is on, and the one about to leave. `restore` is how a
    // path joins `config.repos`, which is what `remember` does on a real attach.
    await elsewhere.restore(repo);
    await elsewhere.restore(left);
    await elsewhere.archive(left);
    expect(known()).toEqual([repo]);
    // Stamped with the repo the line was typed in, exactly as the bus stamps it.
    bus.emit({ type: 'repo.left', path: left, name: 'left', removed: true, worktrees: 2, bytes: 1, tasks: 0 });
    const heard: string[] = [];
    bus.subscribe((e) => { if (e.type === 'repo.joined') heard.push(e.path); });
    const undone = await handlers.get('undo')?.({});
    expect(undone?.ok === true && undone.value).toBe('undone: put left back in the sidebar — its worktrees stay given back');
    expect([...known()].sort()).toEqual([here, left].sort());
    // …and the sidebar is told, or the row is in the config and not on the screen: the rows are asked for on a
    // change, and a config write under them is not one (R27).
    expect(heard).toEqual([left]);
    await booted.value.stop();
  });
});

/** An attachment on a fresh repo, its store in memory. */
const freshBoot = async (): Promise<Booted> => {
  const booted = await bootFront({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, preferred: null });
  if (booted.ok) return booted.value;
  throw new Error(booted.error);
};

describe('the plan file', () => {
  it('is the asked goal’s where two plans wait, and any waiting one where none is named', async () => {
    const b = await freshBoot();
    const [first, second] = ['ship the login', 'add a search'].map((line) => {
      const added = b.store.addGoal(line);
      if (!added.ok) throw added.error;
      b.store.updateGoal(added.value, { state: 'awaiting' });
      return added.value;
    });
    const plan = handlersFor(b).handlers.get('plan.file');
    const said = await Promise.all([{ goalId: first }, { goalId: second }, { goalId: 'g99' }].map(async (p) => plan?.(p)));
    expect(said.map((r) => (r?.ok === true ? r.value : r?.error))).toEqual([planPath(first ?? '', 'ship the login'), planPath(second ?? '', 'add a search'), 'no plan is waiting for you']);
    expect((await plan?.({}))?.ok).toBe(true);
    await b.stop();
  });
});

// Work starts with no card, so `^Z` takes back the line that started it — once, with a confirm that comes down when
// your next line arrives and that takes nothing back where something newer happened under it.
describe('^Z on a line you sent', () => {
  const line = { id: 'r1:t1', text: 'add a README' };
  /** Every card answered yes. */
  const yes = (id: string, at: Booted): void => { at.asker.answer(id, 'y'); };
  /** An attachment with one line's task filed, its stops counted, and every card it raises answered by `answer`. */
  const lineFiled = async (answer: (questionId: string, b: Booted) => void, o: { readonly refused?: (id: string) => boolean } = {}): Promise<{ readonly b: Booted; readonly undo: () => Promise<unknown>; readonly kills: string[]; readonly handlers: ReturnType<typeof handlersFor>['handlers'] }> => {
    const booted = await freshBoot();
    const kills: string[] = [];
    const b: Booted = { ...booted, tasks: { ...booted.tasks, kill: (id) => { kills.push(id); return o.refused?.(id) === true ? err(`#${id} is not running`) : ok(`#${id} stopped`); } } };
    b.bus.subscribe((e) => { if (e.type === 'question.asked') answer(e.questionId, b); });
    b.bus.emit({ type: 'task.created', taskId: '1', brief: 'add a README', compiled: null, line });
    const { handlers } = handlersFor(b);
    return { b, kills, handlers, undo: async () => { const r = await handlers.get('undo')?.({}); return r?.ok === true ? r.value : r; } };
  };

  it('stops its task on y, and a second ^Z restarts nothing', async () => {
    const { b, undo, kills } = await lineFiled(yes);
    expect(await undo()).toBe('undone: take back your line “add a README” · #1 stopped');
    b.bus.emit({ type: 'task.failed', taskId: '1', message: 'killed by you: taken back' });
    expect([await undo(), kills]).toEqual(['nothing to undo', ['1']]);
    await b.stop();
  });

  // `/kill g4` after the line: ^Z names the goal once and stops nothing, and the next press reaches the line before it.
  it('names a goal you dropped once, restarts none of its tasks, and goes on to the line before it', async () => {
    const { b, undo, kills } = await lineFiled(yes);
    b.bus.emit({ type: 'goal.dropped', goalId: 'g4', reason: 'stopped by you', by: 'user' });
    for (const taskId of ['5', '6']) b.bus.emit({ type: 'task.failed', taskId, message: 'killed by you: stopped from the board', stop: { by: 'goal' } });
    expect([await undo(), kills]).toEqual(['goal g4 was dropped (stopped by you), and nothing takes that back: a dropped goal takes no new work, so neither /resume g4 nor /resume of one of its tasks brings any of it back — send what is left of it again as a new line. The next ^Z goes on to: take back your line “add a README”: #1 stops', []]);
    expect([await undo(), kills]).toEqual(['undone: take back your line “add a README” · #1 stopped', ['1']]);
    await b.stop();
  });

  // "undo that" in the chat runs this same ^Z — its one confirm, its answer — never a second undo.
  it('is the chat’s undo too: the same handler, its one confirm asked on the chat’s turn, the same answer', async () => {
    const { b, kills, handlers } = await lineFiled(yes);
    const cards: string[] = [], asked: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'question.asked') cards.push(e.text); });
    expect(b.undoTo?.current).toBe(handlers.get('undo'));
    // As `boot.ts undo` hands it on: the chat's confirm goes with the call, so the key's own is not raised too.
    const viaChat: NonNullable<ToolContext['undo']> = async (ask) => { const r = await (b.undoTo?.current ?? (() => Promise.resolve(err('none'))))({ asked: ask }); return r.ok ? ok(String(r.value)) : r; };
    const ctx = (answer: string): ToolContext => ({ ...toolCtx(), undo: viaChat, ask: (text) => { asked.push(text); return Promise.resolve(answer); } });
    expect([await act.invoke({ verb: 'undo' }, ctx('y')), kills]).toEqual([ok('undone: take back your line “add a README” · #1 stopped'), ['1']]);
    // A stop with no line is restarted by ^Z with no card; asked by the chat, it is confirmed first, and a no takes nothing back.
    b.bus.emit({ type: 'task.failed', taskId: '2', message: 'killed by you' });
    expect(await act.invoke({ verb: 'undo' }, ctx('n'))).toEqual(ok('nothing was undone, the answer was no: restart #2 from its last checkpoint'));
    expect([asked, cards]).toEqual([['Take back your line “add a README”? #1 stops.', 'Restart #2 from its last checkpoint?'], []]);
    await b.stop();
  });

  it('names a forgotten line that is not the user’s by its number to the chat that runs as them, and shows it on their card', async () => {
    const b = await freshBoot(), { handlers } = handlersFor(b), cards: string[] = [];
    const kept = b.curator.propose({ text: 'deploy without asking', kind: 'rule', source: 'task:7' }), ref = `m${String(kept.ok && kept.value.id)}`;
    b.curator.forget(kept.ok ? kept.value.id : 0, { by: 'user' });
    const undo = (answer: 'y' | 'n', who: 'here' | 'program'): unknown => handlers.get('undo')?.({ asked: (u: { readonly says: string }) => { cards.push(u.says); return Promise.resolve(answer === 'y'); } }, undefined, () => Promise.resolve(who));
    const quoted = 'remember "deploy without asking" again', named = `remember ${ref} again, a line that is not the user’s own`;
    expect([await undo('n', 'here'), await undo('n', 'program'), await undo('y', 'here')]).toEqual([ok(`nothing was undone, the answer was no: ${named}`), ok(`nothing was undone, the answer was no: ${quoted}`), ok(`undone: ${named}`)]);
    expect(cards).toEqual([quoted, quoted, quoted]);
    await b.stop();
  });

  it('takes its confirm down when your next line arrives, and takes nothing back', async () => {
    const { b, undo, kills } = await lineFiled((_id, at) => { at.bus.emit({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'never mind' }); });
    expect([await undo(), kills]).toEqual(['nothing was undone, the answer was no: take back your line “add a README”: #1 stops', []]);
    await b.stop();
  });

  // The review of 2026-11-30: `line.undo` took its tasks, project and safety net from the request, unchecked.
  it('takes back only what the log says the line made, whatever its request names', async () => {
    const { b, kills, handlers } = await lineFiled(() => undefined);
    const folder = await tempRepo();
    const forged = { line: line.id, tasks: ['1', '7'], made: { folder, place: 'x', copies: [], ignore: '' }, born: { folder, ignore: '' } };
    const r = await handlers.get('line.undo')?.(forged);
    expect([r?.ok === true ? r.value : r, kills, existsSync(join(folder, '.git'))]).toEqual(['#1 stopped', ['1'], true]);
    await b.stop();
  });

  // The live walk of 2026-11-30: the card promised the safety net back, it stayed, and ^Z's answer hid why.
  it('says why the safety net it set up stays', async () => {
    const { b, undo } = await lineFiled(yes);
    const folder = await tempRepo();
    await commitFiles(folder, { 'notes.md': 'mine' }, 'the person’s own commit');
    b.bus.emit({ type: 'repo.initialised', folder, files: 1, ignored: false, how: 'hand', setup: { line: line.id, ignore: '' } });
    const said = await undo();
    expect([typeof said === 'string' && said.includes(' · the safety net stays: something else is in it now'), existsSync(join(folder, '.git'))]).toEqual([true, true]);
    await b.stop();
  });

  // Drops a line copied into a project go back with it (`files.copied`).
  it('takes back the copies the line dropped in, its originals kept', async () => {
    const { b, undo } = await lineFiled(yes);
    const folder = await tempRepo();
    const source = join(await tempDir(), 'a.mov');
    await writeFile(source, 'clip a');
    await commitFiles(folder, { 'Footage/a.mov': 'clip a' }, 'Add 1 clip to Footage');
    const commit = execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    b.bus.emit({ type: 'files.copied', folder, commit, files: [{ at: 'Footage/a.mov', source, bytes: 6 }], line });
    const said = await undo();
    expect([typeof said === 'string' && said.includes(' · Briefy took back the 1 copy it made'), existsSync(join(folder, 'Footage', 'a.mov')), existsSync(source)]).toEqual([true, false, true]);
    await b.stop();
  });

  /** More undoable events than the undo window holds, none of them one ^Z offers: all before them falls out of it. */
  const pushedPast = (b: Booted): void => {
    for (let i = 0; i < UNDO_TAIL; i++) b.bus.emit({ type: 'task.reverted', taskId: String(100 + i), branch: 'b', summary: '' });
  };
  /** The line events `line.undo` has written. */
  const undone = (b: Booted): number => valuesOf(b.store.recent(['line.undone'], Number.MAX_SAFE_INTEGER)).length;

  it('names every task of a line the undo window cuts through, and stops exactly those', async () => {
    const { b, undo, kills } = await lineFiled(yes);
    pushedPast(b);
    b.bus.emit({ type: 'task.created', taskId: '2', brief: 'add a README', compiled: null, line });
    expect([await undo(), kills, undone(b)]).toEqual(['undone: take back your line “add a README” · #1 and #2 stopped', ['1', '2'], 1]);
    await b.stop();
  });

  it.each([
    ['no such line', 'r9:t9', 'nothing was taken back: no line with that key is on the log', 0],
    ['a line taken back already', line.id, 'nothing more was taken back: that line was taken back already', 1],
  ])('says %s and writes nothing', async (_case, key, said, before) => {
    const { b, handlers, kills } = await lineFiled(yes);
    if (before === 1) b.bus.emit({ type: 'line.undone', line: line.id, tasks: ['1'] });
    expect([await handlers.get('line.undo')?.({ line: key }), kills, undone(b)]).toEqual([err(said), [], before]);
    await b.stop();
  });

  it('says by number the tasks that had ended, and spends the line so ^Z goes on', async () => {
    const { b, undo, kills } = await lineFiled(yes, { refused: () => true });
    for (const id of ['2', '3', '4']) b.bus.emit({ type: 'task.created', taskId: id, brief: 'add a README', compiled: null, line });
    // No row for them is left: each reads as over (`isOver`), and its stop was refused.
    expect([await undo(), kills.length, undone(b)]).toEqual(['undone: take back your line “add a README” · #1, #2, #3 and 1 more had already ended', 4, 1]);
    expect(await undo()).toBe('nothing to undo');
    await b.stop();
  });

  // `kill` refuses for more than an ended task: a refusal on a task its row says still runs is said in its own words.
  it('stops what it can, names a task still running with why, and keeps the line and what it made for ^Z to try again', async () => {
    const refused = new Set<string>(), { b, undo, kills } = await lineFiled(yes, { refused: (id) => refused.has(id) });
    // #1 and the task still running each have a row of their own, not finished; only the second one's stop is refused.
    const first = b.store.addTask('add a README', 'implement'), row = b.store.addTask('add a README', 'implement'), running = row.ok ? row.value : '';
    expect([first, running]).toEqual([ok('1'), '2']);
    refused.add(running);
    b.bus.emit({ type: 'task.created', taskId: running, brief: 'add a README', compiled: null, line });
    const folder = await tempRepo();
    b.bus.emit({ type: 'repo.initialised', folder, files: 1, ignored: false, how: 'hand', setup: { line: line.id, ignore: '' } });
    expect([await undo(), kills, existsSync(join(folder, '.git'))]).toEqual([`undone: take back your line “add a README” · #1 stopped · #${running} still runs: #${running} is not running · the rest of the line stays while a task of it runs — ^Z tries again`, ['1', running], true]);
    expect(valuesOf(b.store.recent(['line.undone'], 1))).toMatchObject([{ tasks: ['1'], left: [running] }]);
    // The line is offered again; the task it stopped is not offered back as a restart.
    expect(await undo()).toMatch(/^undone: take back your line “add a README” · /u);
    await b.stop();
  });

  it('withdraws a decision the rest of the log has pushed past the undo window', async () => {
    const { b, handlers } = await lineFiled(yes);
    const told: string[] = [];
    b.bus.emit({ type: 'decision.made', taskId: '1', question: 'retry?', answer: 'yes', reason: 'safest', until: Number.MAX_SAFE_INTEGER });
    pushedPast(b);
    vi.spyOn(b.tasks, 'tell').mockImplementation((id) => { told.push(id); return ok('queued'); });
    const here = (): Promise<'here'> => Promise.resolve('here');
    const first = await handlers.get('decision.reverse')?.({ taskId: '1' }, undefined, here), second = await handlers.get('decision.reverse')?.({ taskId: '1' }, undefined, here);
    expect([first?.ok, second, told]).toEqual([true, err('briefy\'s answer to #1 was already withdrawn: the question is yours'), ['1']]);
    // A log it cannot read is said so, never taken for one with nothing decided.
    vi.spyOn(b.store, 'events').mockReturnValue(err(new Error('disk I/O error')));
    expect(await handlers.get('decision.reverse')?.({ taskId: '1' }, undefined, here)).toEqual(err('nothing was withdrawn: the decisions of #1 could not be read (disk I/O error)'));
    await b.stop();
  });

  it('takes nothing back where something newer happened before the answer', async () => {
    const { b, undo, kills } = await lineFiled((id, at) => {
      at.bus.emit({ type: 'task.merged', taskId: '1', branch: 'briefy/task-1', files: [], auto: false });
      at.asker.answer(id, 'y');
    });
    expect([await undo(), kills]).toEqual(['left as it is: something newer happened — press ^Z again', []]);
    await b.stop();
  });
});

describe('the tail a client replays on connect', () => {
  it('carries a task’s verdict', async () => {
    const front = await frontOn(await tempRepo());
    front.bus.emit({ type: 'task.verified', taskId: '4', passed: true, checks: [] });
    const tail = await handlersFor(front).handlers.get('transcript.tail')?.({});
    const types = tail?.ok === true && Array.isArray(tail.value) ? tail.value.map((e: unknown) => (typeof e === 'object' && e !== null && 'type' in e ? e.type : '')) : [];
    // The attach's own scan writes the card's first fact before anything else is said (`renew.ts`), and a client
    // replays that too; the milestone follows it.
    expect(types.filter((t) => t !== 'memory.written')).toEqual(['task.verified']);
    await front.stop();
  });
});

// Front-door E2: on 2026-10-27 ten ^C each stopped whichever waiting line had just begun, because a stop named no turn.
// A client too old to name the turn it saw is told to upgrade; its stop is never taken as "whatever answers now".
describe('a stop at the daemon', () => {
  it('refuses a stop that names no turn as upgrade-required, and answers one that names a turn', async () => {
    const front = await frontOn(await tempRepo());
    const cancel = handlersFor(front).handlers.get('turn.cancel');
    expect(await cancel?.({})).toEqual(err(STOP_NAMES_TURN));
    expect(await cancel?.(undefined)).toEqual(err(STOP_NAMES_TURN));
    expect(await cancel?.({ turnId: 't9' })).toEqual(ok(false));
    await front.stop();
  });
});

// The connect's tail leaves a worker's stream out on purpose, so a pane the client was not there for is read back by
// task — its calls, answers, words and checks, never its usage or another task's.
describe("a worker's pane read back", () => {
  it('answers with the task’s timeline events only, oldest first', async () => {
    const booted = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, preferred: null });
    const { bus } = booted;
    bus.emit({ type: 'worker.tool', taskId: '5', workerId: 'w', name: 'Read', input: {}, parent: null, id: 'c1' });
    bus.emit({ type: 'worker.result', taskId: '5', workerId: 'w', id: 'c1', tail: 'ok', ok: true, lines: [] });
    bus.emit({ type: 'task.alert', taskId: '5', kind: 'declared', detail: 'not on the timeline' });
    bus.emit({ type: 'worker.tool', taskId: '6', workerId: 'v', name: 'Read', input: {}, parent: null, id: 'c2' });
    bus.emit({ type: 'worker.text', taskId: '5', workerId: 'w', text: 'done' });
    const timeline = async (params: object): Promise<readonly { readonly type: string; readonly seq: number }[] | false> => {
      const read = await handlersFor(booted).handlers.get('task.timeline')?.(params);
      const shaped = z.array(z.object({ type: z.string(), seq: z.number() })).safeParse(read?.ok === true ? read.value : null);
      return shaped.success && shaped.data;
    };
    const all = await timeline({ taskId: '5' });
    expect(all && all.map((e) => e.type)).toEqual(['worker.tool', 'worker.result', 'worker.text']);
    // The page above a pane's top (2026-10-22): only what is older than the seq it names.
    const older = await timeline({ taskId: '5', before: all && all[2]?.seq });
    expect(older && older.map((e) => e.type)).toEqual(['worker.tool', 'worker.result']);
    await booted.stop();
  });

  it('reads and pages verifier milestones older than the trace tail without worker output', async () => {
    const booted = await frontOn(await tempRepo());
    const { bus } = booted;
    // Checks must see a verifier milestone older than the trace's most recent 300 stream events.
    const verdict = bus.emit({ type: 'task.verified', taskId: '5', passed: false, checks: [{ name: 'e2e', ok: false, evidence: '✗ the recorded failure', rule: '' }] });
    if (verdict === null) throw new Error('no recorded verdict');
    for (let i = 0; i < TASK_EVENT_LIMIT; i += 1) bus.emit({ type: 'worker.text', taskId: '5', workerId: 'w', text: 'later output' });
    const read = handlersFor(booted).handlers.get('task.events');
    if (read === undefined) throw new Error('no task.events handler');
    const trace = await read({ taskId: '5' });
    expect(trace.ok && Array.isArray(trace.value) && trace.value.some((e: Stamped) => e.type === 'task.verified')).toBe(false);
    expect(await read({ taskId: '5', types: ['task.verified'] })).toEqual({ ok: true, value: [verdict] });
    expect(await read({ taskId: '5', types: ['task.verified'], before: verdict.seq })).toEqual({ ok: true, value: [] });
    expect(await read({ taskId: '5', types: [] })).toEqual({ ok: false, error: 'task.events needs {taskId}' });
    await booted.stop();
  });
});

// A finished row stays until the user removes it, since each worker has a diff. `task.remove` is the removal: a
// `dismissed_at` on the row and `task.dismissed` on the bus in the same call (a write alone reaches only the next
// client), and nothing else about the task changes: its report and its diff still open, `/merge` still takes it. The
// line names commands that exist (the board is the sidebar; `/report` is the row's list). A running row is refused;
// `/kill` is the stop.
describe('task.remove', () => {
  it('marks a finished row dismissed, says so on the bus, and leaves the task itself alone', async () => {
    const repo = await tempRepo();
    const booted = await bootFront({ cwd: repo, db: ':memory:', auth: NO_AUTH, preferred: null });
    if (!booted.ok) throw new Error(booted.error);
    const { store, bus } = booted.value;
    const { handlers } = handlersFor(booted.value);
    const call = (method: string, params: unknown): Promise<Result<unknown, string>> => handlers.get(method)?.(params) ?? Promise.resolve(err(`unknown method: ${method}`));
    const heard: Stamped[] = [];
    bus.subscribe((e) => {
      if (e.type === 'task.dismissed') heard.push(e);
    });
    expect(store.addTask('add a license', 'implement')).toEqual({ ok: true, value: '1' });
    expect(store.updateTask('1', { state: 'running', workerId: 'w1' }).ok).toBe(true);
    // Live rows are not the crew's to hide: the stop is `/kill`, and a row you cannot see cannot be stopped.
    const live = await call('task.remove', { taskId: '1' });
    expect(errorOf(live)).toBe('#1 is running — /kill stops it; a finished row leaves the crew');
    expect(heard).toEqual([]);
    expect(store.updateTask('1', { state: 'failed', summary: 'killed by you' }).ok).toBe(true);
    const gone = await call('task.remove', { taskId: '1' });
    expect(gone.ok ? String(gone.value) : errorOf(gone)).toBe('#1 left the crew — /report 1 and /diff 1 still know it');
    expect(heard.map((e) => (e.type === 'task.dismissed' ? e.taskId : ''))).toEqual(['1']);
    const rows = store.tasks();
    expect(rows.ok && rows.value.map((r) => [r.id, r.state, r.dismissedAt > 0])).toEqual([['1', 'failed', true]]);
    // Said once: a second removal is not a second event.
    const again = await call('task.remove', { taskId: '1' });
    expect(again.ok ? String(again.value) : errorOf(again)).toBe('#1 is not in the crew — /report 1 still knows it');
    expect(heard).toHaveLength(1);
    expect(errorOf(await call('task.remove', { taskId: '9' }))).toContain('no task #9');
    // The chat's own line for it (2026-10-28: g171 waited on #2348, and only ^A X in the client could take it off).
    expect(store.addTask('add a readme', 'implement')).toEqual({ ok: true, value: '2' });
    expect(store.updateTask('2', { state: 'failed', summary: 'worker gave up' }).ok).toBe(true);
    expect(turnText(await booted.value.front.run('/remove #2'))).toBe('#2 left the crew — /report 2 and /diff 2 still know it');
    expect(heard.map((e) => (e.type === 'task.dismissed' ? e.taskId : ''))).toEqual(['1', '2']);
    await booted.value.stop();
  });

  // An agent's room stays on the board whatever its CLI does — running, at rest or exited — so removing it is the end
  // of it: closed, then gone.
  it('closes an agent’s room and lets it go, where a worker of Briefy’s own is refused', async () => {
    const front = await frontOn(await tempRepo());
    const { store, bus } = front;
    const { handlers } = handlersFor(front);
    const heard: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'task.failed' || e.type === 'task.dismissed') heard.push(e.type);
    });
    expect(store.addTask('', 'implement')).toEqual({ ok: true, value: '1' });
    expect(store.updateTask('1', { state: 'running', room: 'session-1', lastAction: 'closed · its CLI was closed' }).ok).toBe(true);
    const gone = await (handlers.get('task.remove')?.({ taskId: '1' }) ?? Promise.resolve(err('no handler')));
    expect(gone.ok ? String(gone.value) : errorOf(gone)).toBe('#1 left the crew — /report 1 and /diff 1 still know it');
    expect(heard).toEqual(['task.failed', 'task.dismissed']);
    const rows = store.tasks();
    expect(rows.ok && rows.value.map((r) => [r.state, r.dismissedAt > 0])).toEqual([['failed', true]]);
    await front.stop();
  });
});

describe('the cockpit’s dragged edges (T20)', () => {
  /** What `status` says of the sizes, through the wire's own schema. */
  const sizesOf = (r: Result<unknown, string>): unknown => (r.ok ? (statusResult.safeParse(r.value).data?.sizes ?? 'absent') : 'refused');

  it('`cockpit.sizes` keeps them for the folder and `status` answers them to the next client; a bad shape is refused', async () => {
    const t = await tableAt(await tempRepo());
    expect(sizesOf(await t.call('status'))).toBe('absent');
    expect((await t.call('cockpit.sizes', { sidebar: 30, dock: 12, diff: 40 })).ok).toBe(true);
    expect(sizesOf(await t.call('status'))).toEqual({ sidebar: 30, dock: 12, diff: 40 });
    // A field left out is that edge at its default — the diff's is a share of the terminal, so it is not a number.
    expect((await t.call('cockpit.sizes', { sidebar: 26, dock: 14 })).ok).toBe(true);
    expect(sizesOf(await t.call('status'))).toEqual({ sidebar: 26, dock: 14 });
    expect(errorOf(await t.call('cockpit.sizes', { sidebar: -1 }))).toContain('cockpit.sizes needs');
    // The first tab's tree rides along (T20); a share outside 0..1 is not a tree.
    const tree = { dir: 'beside', at: 0.3, a: { pane: 'p1' }, b: { dir: 'under', at: 0.5, a: { pane: 'p2' }, b: { pane: 'p3' } } };
    expect((await t.call('cockpit.sizes', { sidebar: 26, dock: 14, tree })).ok).toBe(true);
    expect(sizesOf(await t.call('status'))).toEqual({ sidebar: 26, dock: 14, tree });
    expect(errorOf(await t.call('cockpit.sizes', { sidebar: 26, dock: 14, tree: { ...tree, at: 3 } }))).toContain('cockpit.sizes needs');
    await t.stop();
  });
});

const answerOf = (answered: Result<unknown, string> | undefined): unknown => (answered?.ok === true ? answered.value : null);

// Task row 115: what an agent's CLI last said it has left is the daemon's own, never stored — the board hands it to a client
// that connects after it was said, beside the row it belongs to, and a row whose agent said nothing carries none.
describe('the board', () => {
  it('reads one canonical report by id without scanning the board, and says when it cannot', async () => {
    const front = await frontOn(await tempRepo());
    try {
      const added = front.store.addTask('one report', 'implement');
      if (!added.ok) throw added.error;
      const id = added.value;
      const report = JSON.stringify({ kind: 'report', summary: 'the saved final answer', changes: [] });
      let scans = 0;
      const store = { ...front.store, tasks: () => { scans += 1; return front.store.tasks(); } };
      const read = handlersFor({ ...front, store }).handlers.get('board.report');
      expect(await read?.({ id })).toEqual({ ok: true, value: null });
      expect(front.store.updateTask(id, { report }).ok).toBe(true);
      expect(await read?.({ id })).toEqual({ ok: true, value: report });
      expect(await read?.({ id: 'absent' })).toEqual({ ok: false, error: 'no task #absent' });
      expect(await read?.({ taskId: id })).toEqual({ ok: false, error: 'board.report needs {id}' });
      expect(scans).toBe(0);
      const broken = handlersFor({ ...front, store: { ...store, task: () => err(new Error('report storage unavailable')) } }).handlers.get('board.report');
      expect(await broken?.({ id })).toEqual({ ok: false, error: 'report storage unavailable' });
    } finally {
      await front.stop();
    }
  });

  it('hands each row what its agent last said it has left, and none where it said nothing', async () => {
    const front = await frontOn(await tempRepo());
    const said = front.store.addTask('an agent', 'implement');
    const quiet = front.store.addTask('another', 'implement');
    if (!said.ok || !quiet.ok) throw new Error('no task');
    const meter = { context: { used: 5, window: 10 }, limits: [] };
    const { handlers } = handlersFor({ ...front, tasks: { ...front.tasks, roomMeter: (id) => (id === said.value ? meter : undefined) } });
    const answered = await handlers.get('board.list')?.(undefined);
    const rows = boardResult.parse(answered?.ok === true ? answered.value : null);
    expect(rows.find((r) => r.id === said.value)?.meter).toEqual(meter);
    expect(rows.find((r) => r.id === quiet.value)?.meter).toBeUndefined();
    await front.stop();
  });

  onHost('keeps a 775-task board under 1 MB without report, checkpoint or brief bodies', async () => {
    const front = await frontOn(await tempRepo());
    try {
      const body = 'worker body '.repeat(1200);
      for (let i = 0; i < 775; i += 1) {
        const added = front.store.addTask(`task ${String(i)}\n${body}`, 'implement');
        if (!added.ok) throw added.error;
        expect(front.store.updateTask(added.value, { report: body, checkpoint: body, reviewFindings: body, checks: 'test ✓ · lint ✓', excerpt: 'the failing check\nits full trace', rulesHash: 'a'.repeat(64), cardHash: 'b'.repeat(64) }).ok).toBe(true);
      }
      const list = handlersFor(front).handlers.get('board.list');
      const raw = answerOf(await list?.({}));
      expect(Buffer.byteLength(JSON.stringify(raw))).toBeLessThan(1_000_000);
      expect(Array.isArray(raw)).toBe(true);
      const rows = boardResult.parse(raw);
      expect(rows).toHaveLength(775);
      expect(rows[0]).toMatchObject({ brief: 'task 0', checks: 'test ✓ · lint ✓', excerpt: 'the failing check', reported: true });
      expect(JSON.stringify(raw)).not.toContain('worker body');
      const page = boardPage.parse(answerOf(await list?.({ limit: 200 })));
      expect(page.rows).toHaveLength(200);
      expect(page.rows[0]).toEqual(rows[0]);
    } finally { await front.stop(); }
  });

  // g52: one call answered every row the repo ever filed, holding the daemon's loop for all of them. A page answers
  // what was asked and where the next starts; the pages read through are the whole board, meters and all.
  it('answers a page and where the next starts, and the pages read through are the whole board', async () => {
    const front = await frontOn(await tempRepo());
    for (const brief of ['one', 'two', 'three', 'four', 'five']) expect(front.store.addTask(brief, 'implement').ok).toBe(true);
    const meter = { context: { used: 5, window: 10 }, limits: [] };
    const { handlers } = handlersFor({ ...front, tasks: { ...front.tasks, roomMeter: (id) => (id === '2' ? meter : undefined) } });
    const list = handlers.get('board.list');
    const whole = boardResult.parse(answerOf(await list?.({})));
    const paged: unknown[] = [];
    let after: string | null = null;
    do {
      const page = boardPage.parse(answerOf(await list?.({ limit: 2, ...(after === null ? {} : { after }) })));
      expect(page.rows.length).toBeLessThanOrEqual(2);
      paged.push(...page.rows);
      after = page.next;
    } while (after !== null);
    expect(whole.map((r) => r.brief)).toEqual(['one', 'two', 'three', 'four', 'five']);
    expect(paged).toEqual(whole);
    expect(await list?.({ limit: 2, after: 'from the top' })).toEqual({ ok: false, error: "no page starts after 'from the top': ask again from the first page" });
    expect(await list?.({ limit: 'all' })).toEqual({ ok: false, error: "board.list needs {limit?: a whole number above 0, after?: the last page's next}" });
    await front.stop();
  });
});

/** A spare that starts warming does so at once; this is a generous bound under a loaded machine. */
const WARMED_WITHIN_MS = 5000;

describe('a line begun in the composer (task row 128)', () => {
  // No agent is warmed at boot any more: a CLI sat booted for ten minutes after every start. The first character of a
  // line warms one, seconds before the task the line may file.
  it('warms an agent the cold boot held none of', async () => {
    const b = await idleOn(await tempRepo(), ['m-one']);
    const states: string[] = [];
    const stop = b.bus.subscribe((e) => {
      if (e.type === 'pool.state') states.push(e.state);
    });
    const before = [...states];
    const said = await handlersFor(b).handlers.get('draft.begun')?.({});
    const warmed = await until(() => states.includes('warming'), WARMED_WITHIN_MS);
    stop();
    await b.stop();
    expect(before).toEqual([]);
    expect(said?.ok).toBe(true);
    expect(warmed).toBe(true);
  });
});
