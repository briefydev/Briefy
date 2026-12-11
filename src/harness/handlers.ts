// What a client may ask of one repo (R25): every task, goal, memory and rules call, bound to one attachment. The
// daemon owns the socket and the routing; this file owns the answers.
import { nativePickerNotice } from '../providers/front.js';
import { whyOf } from './why.js';
import { relayUp } from './relay-reach.js';
import { DECLARATION, declaredChecks, declaredPolicy, detectedIn } from './checks.js';
import { grantState } from '../memory/grants.js';
import { basename, join } from 'node:path';
import { compileMemory } from '../memory/compile.js';
import { shownPrs } from '../memory/store-prs.js';
import { planPath } from './plan-doc.js';
import { lineUndo, UNDO_TAIL, UNDOABLE, undoHandler } from './undo-door.js';
import { putBack } from './own-door.js';
import { putProjectBack } from './snapshot.js';
import { reverseDecision } from './answerer.js';
import { dismissFinding } from './dismiss.js';
import { removeRow } from './crew.js';
import { restoreLine } from './repo-leave.js';
import { chatBack, sinceStart } from './chat-start.js';
import { renewUndo } from './renew.js';
import { asKind, listMemories } from '../memory/view.js';
import { ONE_FACT } from '../memory/kinds.js';
import { ownCallsInWorkers, readConfig, rolesIn } from '../core/config.js';
import { MEMORY, WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { withSentPictures } from './sent-pictures.js';
import { nativeUsage } from '../providers/native-control.js';
import { realDirIn } from '../core/files.js';
import { readPreview } from './preview.js'; import { imageHandlers } from './task-image.js';
import { buildStamp } from './install.js';
import { goalAsks, readyGoals } from './goal-report.js';
import { cancelParams, STOP_NAMES_TURN, cockpitSizes, frameParams, answerParams, cardParams, dismissParams, forgetParams, frontParams, goalParams, grantParams, hunkParams, keysParams, memoryParams, pinParams, readParams, renewUndoParams, repoPathParams, restoreParams, planParams, profileParams, reviewParams, resizeParams, rulesParams, screenParams, tailParams, taskParams, taskEventsParams, TASK_EVENT_LIMIT, timelineParams, TIMELINE_EVENTS, REPLAYED_EVENTS, tellParams, turnParams, joinParams, whyParams } from '../core/rpc.js';
import { err, mapErr, ok, type Result } from '../core/result.js';
import { screenTail } from './screen.js';
import type { Booted } from './boot.js';
import { tasksHere } from './assign.js';
import { NOT_A_REPO } from './booted.js';
import { dropTask, mergeTask, reportOf, revertMerge } from './results.js';
import { diffOf, rejectHunk } from './branch-diff.js';
import { findingsOf } from './findings.js';
import { taskCost } from './spend.js';
import { testsOf } from './digest.js';
import { exportManagedSection, writeRulesFiles } from '../workers/rules-files.js';
import { rowOfWorker } from '../workers/adapter.js';
import { frontAllowance, frontPaid, keyRows, loginsBehind, workerFaces } from '../providers/index.js';
import { withSpend } from './key-spend.js';
import { spawns } from './roles.js';
import { roleSet } from './role-command.js';
import { browserLink } from '../clients/browser.js';
import { prTask } from './pr-open.js';
import { settingsHandlers } from './settings-handlers.js';
import { closedLine } from './ask.js';
import { steerHandler } from './front-steer.js';
import { roomHandlers } from './room-handlers.js';
import { taking, type Handler } from './taking.js';
import { boardHandlers } from './board-list.js';
import { resumeHandlers } from './resume.js';
import { frontRequestValue } from './front-request.js';
import { requestHandlers, withRequestGoal } from './request-look.js';
import { lineFrom } from './front-actions.js';
import type { Caller } from './front-lane.js';
import { filesOff, forgetRepo, stateOff } from '../workers/diff-hub.js';
import { paneHandler } from './diff-pane.js';
import { warmTape } from './jobs.js';
import { frontToolsHandler } from './front-tools.js';
import { BOOT_AT } from './up-marks.js';

export type { Handler } from './taking.js';


const FILES_LIMIT = 2000;
/** What Briefy does to a repo itself that its kept files and state may not have seen (`diff-hub.ts forgetRepo`). */
const REPO_CHANGES: ReadonlySet<string> = new Set(['task.merged', 'goal.merged', 'task.reverted', 'repo.renewed', 'repo.initialised', 'repo.left']);

/** Each attachment's lines in flight, whichever of its tables took them. */
const lines = new WeakMap<Booted, { n: number }>();

export const handlersFor = (b: Booted): { handlers: Map<string, Handler>; isBusy: () => boolean } => {
  b.bus.subscribe((e) => { if (REPO_CHANGES.has(e.type) && b.repo !== '') forgetRepo(b.repo); });
  const { front, asker, store } = b; const logins = loginsBehind(() => front.loginStatus(), () => { b.bus.emit({ type: 'models.discovered', models: front.list().length, asked: new Date().toISOString() }); }); logins();
  // Every path here is this attachment's repo: one daemon serves several, and its own cwd is only one of them
  // (R20 review — the results loop was running git in the wrong checkout). An attachment that is on no repo at
  // all used to fall back to `process.cwd()` — the folder the daemon happened to be started in, which nobody
  // attached to and nobody was told about. Driven 2026-09-05 with a daemon started outside a repo: `repo.read`
  // handed `.ssh/id_rsa` and `.env` back over the socket, `repo.files` listed that folder, `repo.state` called
  // it `(detached)`, and `/export` would have written AGENTS.md into it. There is no repo here to answer about,
  // so every call that is about one says that state instead — the words the pool already says (R17, bugs.md).
  const inRepo = <T>(then: (root: string) => Promise<Result<T, string>>): Promise<Result<T, string>> => (b.repo === '' ? Promise.resolve(err(NOT_A_REPO)) : then(b.repo));
  // The lines answering or waiting their turn: `status.busy` until the last of them is answered — counted by attachment,
  // so the table built again for a folder grown into a repo still counts the line answering on this one (`serve.ts`).
  const turns = lines.get(b) ?? { n: 0 }; lines.set(b, turns);
const handlers = new Map<string, Handler>([['front.tools', frontToolsHandler(b)]]);
  handlers.set('status', () => Promise.resolve(ok({ build: buildStamp(), candidate: front.candidate, prefixHash: front.prefixHash, busy: turns.n > 0, bootAt: BOOT_AT, pending: asker.pending(), waiting: front.waiting(), quota: b.quota?.view() ?? {}, card: compileMemory(store, b.repo).card, adapters: b.adapters, terminals: b.terminals, theme: b.theme(), relay: relayUp(), effort: b.tasks.effort(), profile: b.tasks.profile(), shadow: b.tasks.shadow(), ...(b.sizes.read() === null ? {} : { sizes: b.sizes.read() }), browser: browserLink()?.status(), ready: readyGoals(store, b.repo), asks: goalAsks(store, b.repo) })));
  // **A second line waits its turn** (row 41): the front's lane answers them one at a time, in the order they
  // came. Refused only past `FRONT.linesWaiting` waiting for the conversation (`front-lane.ts FULL`) — an action never
  // waits, so a burst of them is never refused — in the words a client says itself (`saidOnTheBus`).
  handlers.set('turn.run', async (params, signal) => {
    const p = turnParams.safeParse(params); if (!p.success) return err('turn.run needs {input}');
    // The repo the line was kept under is the one it came in on: a folder can grow into a repo while the line answers.
    const repo = b.repo;
    const go = async (caller: Caller | undefined): Promise<Result<unknown, string>> => {
      // A phone's pictures become the mentions a dropped one is (`sent-pictures.ts`), before the line waits its turn. No pictures, no wait: the line keeps its place.
      const line = p.data.images === undefined ? ok(p.data.input) : await withSentPictures(paths.home, p.data.input, p.data.images); if (!line.ok) return line; turns.n += 1;
      const r = await front.run(line.value, { ...lineFrom(p.data), ...(p.data.ref === undefined ? {} : { ref: p.data.ref }), ...(p.data.kind === undefined ? {} : { as: p.data.kind }), ...(p.data.context === undefined ? {} : { context: p.data.context }), ...(p.data.door === undefined ? {} : { door: p.data.door }), ...(p.data.toolOwner === undefined ? {} : { toolOwner: p.data.toolOwner }), ...(caller === undefined ? {} : { signal: caller }) }).finally(() => { turns.n -= 1; });
      return r.ok ? withRequestGoal(store, repo, p.data.ref, frontRequestValue(r.value)) : r;
    };
    return go(signal);
  });
  // A socket that came back for its line (`turn-join.ts`): the line's own answer, never the line run again.
  handlers.set('turn.join', taking(joinParams, 'turn.join needs {ref}', async (p) => { const r = await front.join(p.ref); return r.ok ? withRequestGoal(store, b.repo, p.ref, frontRequestValue(r.value)) : r; }));
  handlers.set('turn.steer', steerHandler(front.steer));
  // The picker row that stands for a role's model: the candidate itself for the roles that call from the daemon,
  // the row that runs it for the roles that spawn (`rowOfWorker`); '' when no row does.
  handlers.set('front.list', async () => { const [config, usage] = await Promise.all([readConfig(paths.config), nativeUsage()]); const ownCalls = ownCallsInWorkers(config, b.folder), fronts = front.list(), known = logins();
    return ok({ notice: nativePickerNotice(b.auth, { enabled: config.nativeCodex.enabled }, fronts), chosen: ownCalls ? rolesIn(config, b.folder)['front'] !== undefined : config.front !== null, fronts: fronts.map((f) => ({ ...f, paid: frontPaid(f), ...frontAllowance(f), ...(ownCalls && known[f.id] !== undefined ? { login: known[f.id] } : {}) })), roles: b.tasks.roles().map((r) => ({ ...r, front: spawns(r.role) ? rowOfWorker(fronts, r.model) : r.model })), keys: withSpend(keyRows(), store), ...tasksHere({ ownCalls, assign: b.assign }), workers: workerFaces().map(({ id, name, mark, paid }) => ({ id, name, mark, paid })), nativeUsage: usage }); });
  handlers.set('role.set', roleSet(b, front));
  // A CLI its own status read calls signed out is offered its sign-in at the pick; `fresh` is a sign-in just made.
  handlers.set('front.select', taking(frontParams, 'front.select needs {id}', (p) => front.select(p.id, { fresh: p.fresh === true, signedOut: p.fresh !== true && logins()[p.id]?.signedIn === false })));
  // The board beside the Briefy tab reads this repo's pull requests (2026-09-24); read-only, the watch's own rows.
  handlers.set('prs.list', () => Promise.resolve(mapErr(shownPrs(store, b.repo), (e) => e.message)));
  handlers.set('goals.list', () => Promise.resolve(mapErr(store.goals(), (e) => e.message)));
  handlers.set('goal.plan', (params) => {
    const p = planParams.safeParse(params);
    if (!p.success) return Promise.resolve(err('goal.plan needs {line}'));
    const planned = b.tasks.plan(p.data.line); return Promise.resolve(planned.ok ? ok(planned.value.ack) : planned);
  });
  // The same re-check `/recheck gN` makes (S151/S178): a failed goal's own checks again, nothing new filed.
  handlers.set('goal.recheck', taking(goalParams, 'goal.recheck needs {goalId}', (p) => b.tasks.recheck(p.goalId)));
  // Only the turn the person saw stops (front-door E2): ten ^C on 2026-10-27 each stopped whichever line had just begun.
  handlers.set('turn.cancel', taking(cancelParams, STOP_NAMES_TURN, (p) => ok(front.cancel(undefined, p.turnId))));
  // `/clear` (task row 104): a new conversation, here and on every client standing in this folder.
  handlers.set('chat.clear', () => front.clear().then(() => ok('')));
  // Walked on the diff reader's thread, not the loop (`diff-hub.ts`): every other call is answered meanwhile.
  handlers.set('repo.files', () => inRepo((root) => filesOff(root, FILES_LIMIT)));
  // From where the conversation starts (task row 104): a `/clear`, or the folder leaving the sidebar, starts it again.
  handlers.set('transcript.tail', (params) => {
    const p = tailParams.safeParse(params ?? {});
    return Promise.resolve(p.success ? mapErr(store.recent(REPLAYED_EVENTS, p.data.limit, undefined, sinceStart(store, b.folder)), (e) => e.message) : err('transcript.tail needs {limit?}'));
  });
  handlers.set('task.tell', (params) => {
    const p = tellParams.safeParse(params);
    return Promise.resolve(p.success ? b.tasks.tell(p.data.taskId, p.data.text) : err('task.tell needs {taskId, text}'));
  });
  // A worker's real terminal (M17 17.2): the screen as data — whole, or as what changed since the client's
  // revision (rooms P1a) — and raw keys into it; the vendor's own terminal opened by `^A a` and closed by ^Q.
  handlers.set('task.screen', taking(screenParams, 'task.screen needs {taskId, tail?}', async (p) => {
    const view = await b.tasks.screen(p.taskId);
    return view.ok && p.tail !== undefined ? ok(screenTail(view.value, p.tail)) : view;
  }));
  handlers.set('task.frame', taking(frameParams, 'task.frame needs {taskId, since}', (p) => b.tasks.frame(p.taskId, p.since)));
  handlers.set('task.attach', taking(taskParams, 'task.attach needs {taskId}', (p) => b.tasks.attach(p.taskId)));
  handlers.set('task.detach', taking(taskParams, 'task.detach needs {taskId}', (p) => b.tasks.detach(p.taskId)));
  // The agents' calls — `task.room`, `room.clis`, `room.signed`, `task.offers`, `task.switch`, `task.rename` — are
  // `room-handlers.ts`'s (task row 113).
  handlers.set('task.keys', taking(keysParams, 'task.keys needs {taskId, bytes}', (p) => b.tasks.keys(p.taskId, p.bytes)));
  handlers.set('task.resize', taking(resizeParams, 'task.resize needs {taskId, cols, rows}', (p) => b.tasks.resize(p.taskId, { cols: p.cols, rows: p.rows })));
  handlers.set('task.pause', (params) => {
    const p = taskParams.safeParse(params);
    return Promise.resolve(p.success ? b.tasks.pause(p.data.taskId) : err('task.pause needs {taskId}'));
  });
  handlers.set('task.kill', (params) => {
    const p = taskParams.safeParse(params);
    return Promise.resolve(p.success ? b.tasks.kill(p.data.taskId) : err('task.kill needs {taskId}'));
  });
  handlers.set('task.first', taking(taskParams, 'task.first needs {taskId}', (p) => b.tasks.first(p.taskId)));
  handlers.set('memory.why', (params) => {
    const p = whyParams.safeParse(params);
    if (!p.success) return Promise.resolve(err(`memory.why needs {query} under ${String(MEMORY.textMax)} bytes — ask it in a line, or give it the id`));
    const record = whyOf(store, p.data.query, b.repo);
    return Promise.resolve(record === null ? err(`nothing kept matches "${p.data.query}"`) : ok(record));
  });
  handlers.set('memory.list', (params) => {
    const p = memoryParams.safeParse(params ?? {});
    const kind = asKind(p.success ? p.data.kind : '');
    return Promise.resolve(ok(listMemories(store, { repo: b.repo, ...(kind === null ? {} : { kind }) })));
  });
  handlers.set('memory.forget', (params) => {
    const p = forgetParams.safeParse(params);
    return Promise.resolve(p.success ? b.curator.forget(p.data.id) : err('memory.forget needs {id}'));
  });
  // The two reads behind the `/memory` and `/checks` surfaces (pass 4 §2). Read-only, and **additional**: the
  // commands themselves are untouched and still answer with text, because the relay and any client with no
  // screens have nothing else (R25). Without these the two modals cannot be drawn at all — a grant lives only in
  // SQLite, and the detector is never reached once a declaration exists.
  handlers.set('grants.list', () => {
    const rows = store.grants(b.repo);
    return Promise.resolve(rows.ok ? ok(rows.value.map((g) => ({ id: g.id, tool: g.tool, target: g.target, state: grantState(g, Date.now()), used: g.used }))) : err(rows.error.message));
  });
  handlers.set('grant.revoke', (params) => {
    const p = grantParams.safeParse(params);
    if (!p.success) return Promise.resolve(err('grant.revoke needs {id}'));
    const done = store.revokeGrant(p.data.id, Date.now());
    return Promise.resolve(mapErr(done, (e) => e.message));
  });
  handlers.set('checks.get', () =>
    inRepo(async (root) => {
      const declared = await declaredChecks(root, '');
      return ok({ path: join(root, DECLARATION), source: declared.source, note: declared.note, declared: declared.source === 'declared' ? [...declared.checks] : [], detected: [...(await detectedIn(root, ''))], policy: await declaredPolicy(root) });
    }),
  );
  handlers.set('task.review', (params) => {
    const p = reviewParams.safeParse(params);
    return Promise.resolve(p.success ? b.tasks.review(p.data.taskId, p.data.again) : err('task.review needs {taskId}'));
  });
  handlers.set('task.pin', (params) => {
    const p = pinParams.safeParse(params);
    return Promise.resolve(p.success ? b.tasks.pin(p.data.target, p.data.adapter) : err('task.pin needs {target, adapter?}'));
  });
  handlers.set('profile.get', () => Promise.resolve(ok(b.tasks.profile())));
  // The cockpit's dragged edges, kept per folder (T20): what `status` answers the next client that attaches here.
  handlers.set('cockpit.sizes', async (params) => {
    const p = cockpitSizes.safeParse(params);
    if (!p.success) return err('cockpit.sizes needs {sidebar?, dock?, diff?, tree?, agents?}: positive integers, a split tree with shares in 0..1, and {task, label} tabs');
    await b.sizes.keep(p.data);
    return ok(true);
  });
  // **The owner takes the switch with the rate on screen** (part E item 3, split 3) — the only way shadow ends.
  // The whole of what confirming *is* lives in `boot.ts` beside the config it writes; this is the terminal path.
  handlers.set('profile.confirm', () => b.tasks.confirmFullAuto());
  handlers.set('profile.set', (params) => {
    const p = profileParams.safeParse(params);
    if (!p.success) return Promise.resolve(err('profile.set needs {profile}'));
    b.tasks.setProfile(p.data.profile);
    return Promise.resolve(ok(p.data.profile));
  });
  const byTask = (name: string, fn: (taskId: string) => Promise<Result<unknown, string>> | Result<unknown, string>): void => {
    handlers.set(name, (params) => {
      const p = taskParams.safeParse(params);
      return Promise.resolve(p.success ? fn(p.data.taskId) : err(`${name} needs {taskId}`));
    });
  };
  byTask('task.diff', (id) => inRepo((root) => diffOf(store, root, id, 'shown')));
  // A worker's pane for a client that was not there when it ran — a restart, a reconnect, a switch back (2026-09-25) —
  // and, a page at a time, what it scrolled back past (2026-10-22).
  // Its tape read on the jobs thread first (scale step 1): the page is then read here from what the thread decoded.
  handlers.set('task.timeline', taking(timelineParams, 'task.timeline needs {taskId}', async (p) => {
    await warmTape(store, p.taskId);
    return mapErr(store.events(p.taskId, WORKER.timelineEvents, TIMELINE_EVENTS, p.before), (e) => e.message);
  }));
  byTask('task.merge', (id) => inRepo((root) => mergeTask({ store, bus: b.bus, asker, reviewing: b.tasks.reviewing }, root, id)));
  byTask('task.pr', (id) => inRepo((root) => prTask({ store, asker, bus: b.bus }, root, id)));
  byTask('task.report', (id) => reportOf(store, id));
  // The report surface's one line the board row does not carry: what the tester's tests proved (P10, filed).
  byTask('task.tests', (id) => ok(testsOf(store, id)));
  // …and the other two, one door each, data rather than prose (R25), each off its one reader (R7) and neither
  // through `task.hunks`, which runs a diff first where `/report` is the slowest modal already (row 20).
  // What the **review** found: the row's `report` column is the *worker's own* report, so the modal built from it
  // drew 13 green ticks and no findings section while three `must-fix` stood against the branch (row 2).
  // What the task **cost**, all of it: the row's `costUsd` is the whole task's, but it cannot say whose the money
  // was — and `tester $0.78 · builder $0.24` is what a developer deciding whether to keep going is reading, not
  // one worker's `$0.24` (row 6).
  for (const [name, read] of [['task.findings', findingsOf], ['task.cost', taskCost]] as const) byTask(name, (id) => ok(read(store, id)));
  byTask('task.drop', (id) => dropTask({ store, bus: b.bus }, id));
  // The row leaves the crew (row 20): the row menu's `remove from the crew`, `^A X` on the row. An agent's room is
  // closed for good first — its CLI stays open on the board until you say you are done with it (2026-10-05).
  byTask('task.remove', (id) => removeRow({ store, bus: b.bus, ...(b.tasks.roomClose === undefined ? {} : { close: b.tasks.roomClose }) }, id));
  byTask('task.revert', (id) => inRepo((root) => revertMerge({ store, bus: b.bus }, root, id)));
  // The change one piece at a time, and taking one back: what the review pane steps through (`diff-pane.ts`).
  handlers.set('task.hunks', paneHandler({ store, bus: b.bus, inRepo }));
  handlers.set('task.reject', (params) => {
    const p = hunkParams.safeParse(params);
    return p.success ? inRepo((root) => rejectHunk({ store, bus: b.bus }, root, p.data.taskId, { file: p.data.file, lines: p.data.lines })) : Promise.resolve(err('task.reject needs {taskId, file, lines}'));
  });
  // `x` in the review pane: the finding the reviewer tied to the hunk you are on, and the reason you typed into
  // the composer. The same function `/dismiss` calls (R7) — the surface has to reach it directly, or the pass
  // could not fold the command into the pane at all.
  handlers.set('task.dismiss', (params) => {
    const p = dismissParams.safeParse(params);
    return Promise.resolve(p.success ? ok(dismissFinding({ store, curator: b.curator }, p.data.taskId, p.data.at, p.data.why)) : err('task.dismiss needs {taskId, at, why}'));
  });
  handlers.set('memory.restore', (params) => {
    const p = restoreParams.safeParse(params);
    if (!p.success) return Promise.resolve(err(`memory.restore needs {text, kind}, and text under ${String(MEMORY.textMax)} bytes — ${ONE_FACT}`));
    const kind = asKind(p.data.kind);
    const kept = b.curator.propose({ text: p.data.text, kind: kind ?? 'project', tags: [], source: 'undo', here: p.data.here });
    // A fact written since that this one corrects is taken over by it: said, with what it was, as every ack says it (row 52).
    return Promise.resolve(kept.ok ? ok(kept.value.replaced.length === 0 ? `remembered again: ${p.data.text}` : kept.value.ack) : kept);
  });
  handlers.set('task.resume', (params) => {
    const p = taskParams.safeParse(params);
    return p.success ? b.tasks.resume(p.data.taskId, undefined, undefined, true) : Promise.resolve(err('task.resume needs {taskId}'));
  });
  handlers.set('task.events', (params) => {
    const p = taskEventsParams.safeParse(params);
    return Promise.resolve(p.success ? mapErr(store.events(p.data.taskId, TASK_EVENT_LIMIT, p.data.types, p.data.before), (e) => e.message) : err('task.events needs {taskId}'));
  });
  // "only under <worktrees>" was a test on a string nobody had resolved: `resolve` normalises `..`, it does not
  // follow a link, so a symlink planted at `<worktrees>/escape` passed the guard and all three rules files
  // landed on whatever it pointed at — while the reply named the in-worktrees paths, so nothing on
  // screen said where the writes had gone (driven 2026-09-05, bugs.md). The kernel resolves it now, and the
  // resolved directory is the one written into: what was checked is what is written to (R17).
  handlers.set('rules.write', async (params) => {
    const p = rulesParams.safeParse(params);
    if (!p.success) return err('rules.write needs {dir, project}');
    const dir = await realDirIn(paths.worktrees, p.data.dir);
    if (dir === '') return err(`rules.write only writes under ${paths.worktrees}`);
    // `writeRulesFiles` opens O_NOFOLLOW, so a rules file someone replaced with a symlink comes back as ELOOP
    // rather than a write through it. That is the answer, not a raw errno on screen (R17, bugs.md, 2026-09-05).
    return mapErr(await writeRulesFiles(compileMemory(store, b.repo), dir, p.data.project.replace(/[\r\n]+/gu, ' ')), (e) => (e.message.startsWith('ELOOP') ? 'a rules file in that worktree is a symlink; Briefy writes only its own files there, so it left it alone' : e.message));
  });
  // `^Z` (`undo-door.ts`), and the one inverse that is a door of its own: a line you sent, taken back whole.
  handlers.set('undo', undoHandler(b, handlers));
  // …and the chat's `act undo` is this same handler (`boot.ts undo`): one undo, whether keyed or asked for in words.
  if (b.undoTo !== undefined) b.undoTo.current = handlers.get('undo') ?? null;
  handlers.set('line.undo', lineUndo(b));
  handlers.set('chat.unedit', (params) => Promise.resolve(putBack(params, b.bus)));
  handlers.set('chat.unrun', (params) => putProjectBack(params, b.bus));
  // `^Z` on an answer the supervisor gave a worker instead of asking you (part E item 3). The whole of what a
  // reversal *is* lives in `harness/answerer.ts`; this is the terminal path to it, which is all a handler is.
  handlers.set('decision.reverse', (params) => {
    const p = taskParams.safeParse(params);
    if (!p.success) return Promise.resolve(err('decision.reverse needs {taskId}'));
    const tail = store.recent(UNDOABLE, UNDO_TAIL);
    return Promise.resolve(reverseDecision({ tail: tail.ok ? tail.value : [], taskId: p.data.taskId, now: Date.now(), bus: b.bus, tell: (taskId, text, by) => b.tasks.tell(taskId, text, by) }));
  });
  // `^Z` after `/repo archive` or `/repo remove` (E7): the row comes back. Archiving wrote two fields of one
  // config file, so this writes them the other way round — no path on disk is opened by either direction.
  handlers.set('repo.restore', async (params) => {
    const p = repoPathParams.safeParse(params);
    if (!p.success) return err('repo.restore needs {path}');
    const wasOut = await b.elsewhere.restore(p.data.path);
    b.bus.emit({ type: 'repo.joined', path: p.data.path, name: basename(p.data.path) || p.data.path });
    // The chat only where the row really was out: a folder added back by hand since has a conversation of its own now.
    if (wasOut) chatBack(b.bus, p.data.path, p.data.chat);
    return ok(restoreLine(b, p.data.path));
  });
  // `^Z` after a set-aside (`renew.ts`): the old rows come back to this folder. The store's view is scoped for
  // reads, and the move is a write across the two keys, which the scoped store carries through unchanged.
  handlers.set('repo.renew.undo', (params) => {
    const p = renewUndoParams.safeParse(params);
    return Promise.resolve(p.success ? ok(renewUndo({ shared: store, bus: b.bus }, p.data)) : err('repo.renew.undo needs {path, previous}'));
  });
  // A line begun in the composer (task row 128): an agent warmed for the task it may file, never one held at boot.
  handlers.set('draft.begun', () => {
    b.tasks.warm();
    return Promise.resolve(ok('warming'));
  });
  // Your own checkout, for the pane that keeps you out of a second terminal (§12 phase 4): read on the diff reader's
  // thread, in the repo's line at git (`diff-hub.ts`).
  handlers.set('repo.state', () => inRepo(stateOff));
  handlers.set('repo.read', (params) => {
    const p = readParams.safeParse(params);
    return p.success ? inRepo((root) => readPreview(root, p.data.path)) : Promise.resolve(err('repo.read needs {path}'));
  });
  // Which plan document the card that is up belongs to, so `^G` opens the right file (§12 phase 3).
  handlers.set('plan.file', () => {
    const goals = store.goals();
    if (!goals.ok) return Promise.resolve(err(goals.error.message));
    const waiting = goals.value.find((g) => g.state === 'awaiting');
    return Promise.resolve(waiting === undefined ? err('no plan is waiting for you') : ok(planPath(waiting.id, waiting.line)));
  });
  handlers.set('rules.export', () => inRepo(async (root) => mapErr(await exportManagedSection(compileMemory(store, b.repo), root, basename(root)), (e) => e.message)));
  handlers.set('question.answer', taking(answerParams, 'question.answer needs {questionId, answer}', (p) => (asker.answer(p.questionId, p.answer, 'owner') ? ok(true) : err(closedLine(asker.closed(p.questionId))))));
  // **Why a card closed** (row 41), for a client that saw it come down with no answer of its own — `briefy say --wait`
  // at a card: the sentence a late answer is refused with (`ask.ts closedLine`), and never a guess at it.
  handlers.set('question.why', taking(cardParams, 'question.why needs {questionId}', (p) => (asker.pending().some((q) => q.questionId === p.questionId) ? err('that card is still open') : ok(closedLine(asker.closed(p.questionId))))));
  for (const [name, answer] of [...settingsHandlers(b), ...roomHandlers(b), ...boardHandlers(store, b.repo, b.tasks.roomMeter, { pending: () => asker.pending(), reviewing: b.tasks.reviewing }), ...resumeHandlers(store, b), ...requestHandlers(store, b.repo, { holds: front.holdsRequest }), ...imageHandlers({ store, drops: join(paths.home, 'drops') }, b.repo)]) handlers.set(name, answer);
  return { handlers, isBusy: () => turns.n > 0 };
};

