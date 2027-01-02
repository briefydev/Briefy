// What a client may ask of one repo (R25): every task, goal, memory and rules call, bound to one attachment. The
// daemon owns the socket and the routing; this file owns the answers.
import { nativePickerNotice } from '../providers/logins.js'; import { withTaskRows } from '../providers/task-rows.js';
import { whyOf } from './why.js'; import { callCut, type Off } from '../core/cut-off.js';
import { relayReach } from '../clients/relay-reach.js';
import { DECLARATION, declaredChecks, declaredPolicy } from './checks.js';
import { grantState } from '../memory/grants.js';
import { basename, join } from 'node:path';
import { compileMemory } from '../memory/compile.js';
import { shownPrs } from '../memory/store-prs.js';
import { planPath } from './plan-doc.js';
import { lineUndo, undoHandler } from './undo-door.js';
import { putBack } from './own-door.js';
import { putProjectBack } from './snapshot.js';
import { reverseDecision } from './answerer.js';
import { dismissFinding } from './dismiss.js';
import { removeRow } from './crew.js';
import { restoreLine } from './repo-leave.js';
import { chatBack, sinceStart } from './chat-start.js'; import { bornAt, chatOpened, chatsListed, recentIn } from '../memory/chats.js'; import { chatOpenParams } from '../core/rpc-chats.js';
import { renewUndo } from './renew.js';
import { asKind, listMemories } from '../memory/view.js'; import { toldIn } from '../memory/store-repo.js';
import { ONE_FACT } from '../memory/kinds.js';
import { readConfig, rolesIn } from '../core/config.js';
import { MEMORY, WORKER } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { pictureCap, withSentPictures } from './sent-pictures.js';
import { nativeUsage } from '../providers/native-control.js'; import { workNow } from '../providers/chat-heard.js';
import { servedWindows } from '../providers/server-window.js'; import { chatUsageSaid } from '../providers/chat-models.js';
import { realDirIn } from '../core/files.js';
import { readPreview } from './preview.js'; import { imageHandlers } from './task-image.js';
import { buildStamp } from './install.js';
import { goalAsks, readyGoals } from './goal-report.js';
import { cancelParams, planFileParams, STOP_NAMES_TURN, cockpitSizes, frameParams, answerParams, cardParams, dismissParams, forgetParams, frontParams, goalParams, grantParams, hunkParams, keysIn, keysParams, memoryParams, pinParams, readParams, renewUndoParams, repoPathParams, restoreParams, profileParams, reviewParams, resizeParams, rulesParams, screenParams, tailParams, taskParams, taskEventsParams, TASK_EVENT_LIMIT, timelineParams, TIMELINE_EVENTS, REPLAYED_EVENTS, tellParams, turnParams, joinParams, whyParams } from '../core/rpc.js';
import { NOT_SEVERAL } from '../core/card-words.js'; import { err, mapErr, mapOk, ok, type Result } from '../core/result.js';
import { screenTail } from './screen.js';
import type { Booted } from './boot.js';
import { pinHeard, tasksHere } from './assign.js';
import { NOT_A_REPO } from './booted.js';
import { mergeTask, revertMerge } from './results.js'; import { reportSaid } from '../tools/unreported.js';
import { dropTask } from './drop-work.js';
import { diffOf, rejectHunk } from './branch-diff.js';
import { findingsOf } from './findings.js';
import { billedToday, taskCost } from './spend.js';
import { exportManagedSection, writeRulesFiles } from '../workers/rules-files.js';
import { rowOfWorker } from '../workers/adapter.js'; import { mergePreview } from '../workers/merge-preview.js'; import { conflictsAhead } from './land-fix.js';
import { frontAllowance, frontPaid, keyRows, workerFaces } from '../providers/index.js'; import { cliRowOf } from '../ui/screens/model-words.js';
import { withSpend } from './key-spend.js';
import { reasonOf, spawns } from './roles.js';
import { OWN_EFFORT } from './effort.js';
import { roleSet } from './role-command.js';
import { browserLink } from '../clients/browser.js'; import { signerOf } from '../clients/phone-card.js'; import { updatePill } from '../clients/update-pill.js';
import { prTask } from './pr-open.js';
import { settingsHandlers } from './settings-handlers.js';
import { answersCard, closedLine, type SentBy } from './ask.js';
import { steerHandler } from './front-steer.js';
import { roomHandlers } from './room-handlers.js';
import { taking, type Asked, type Handler } from './taking.js';
import { forOwner } from '../memory/curator.js';
import { boardHandlers } from './board-list.js';
import { studyGet } from './delivery.js';
import { resumeHandlers } from './resume.js';
import { frontRequestValue } from './front-request.js';
import { requestHandlers, withRequestGoal } from './request-look.js';
import type { z } from 'zod';
import { notAnswered, type Who } from '../core/hello.js';
import { lineFrom } from './front-actions.js'; import { asItIs, lineSender, type Heard } from '../memory/work-origin.js';
import { filesOff, forgetRepo, stateOff } from '../workers/diff-hub.js';
import { paneHandler } from './diff-pane.js';
import { warmTape } from './jobs.js';
import { frontToolsHandler } from './front-tools.js';
import { BOOT_AT } from '../core/boot.js';

export type { Handler } from './taking.js';

const FILES_LIMIT = 2000;
/** What Briefy does to a repo itself that its kept files and state may not have seen (`diff-hub.ts forgetRepo`). */
const REPO_CHANGES: ReadonlySet<string> = new Set(['task.merged', 'goal.merged', 'task.reverted', 'goal.reverted', 'repo.renewed', 'repo.initialised', 'repo.left']);

/** A phone's line or one whose client names itself says who sent it: it takes its place at once, no check waited for. */
const named = (p: z.infer<typeof turnParams>): boolean => p.door === 'remote' || p.via !== undefined;
/** A line as its client sent it, and who that is. */
const lineSaid = (p: z.infer<typeof turnParams>, who: Who | undefined): Parameters<Booted['front']['run']>[1] => ({ ...lineFrom(p, who), sender: lineSender(p, who), ...(p.ref === undefined ? {} : { ref: p.ref }), ...(p.kind === undefined ? {} : { as: p.kind }), ...(p.context === undefined ? {} : { context: p.context }), ...(p.door === undefined ? {} : { door: p.door }), ...(p.toolOwner === undefined ? {} : { toolOwner: p.toolOwner }) });
/** Words typed on a card, as the line they are of whoever sent them. `cut`: over once the phone that sent them is cut off. */
const saidOn = async ({ answer, via, door }: z.infer<typeof answerParams>, by: Who | undefined, { typedIn, cut }: { readonly typedIn: Parameters<Handler>[3]; readonly cut: AbortSignal | undefined }): Promise<SentBy> => {
  const line = { input: answer, via, door }, sender = named(line) ? undefined : by;
  return { ...lineSaid(line, sender), terminal: sender === 'here' ? await typedIn?.() : undefined, ...(cut === undefined ? {} : { signal: cut }) };
};
/** Whether an answer is one of the card's own and no input: one picked for a question the worker of the user's own work put is, but where
 *  only this machine's terminal answers the card: elsewhere it is refused, and moves nothing. An option another sender picks on a
 *  permission prompt carries none of their words, so it is no input to the task. */
const onlyPicked = (card: ReturnType<Booted['asker']['pending']>[number] | undefined, { answer, picked }: Pick<z.infer<typeof answerParams>, 'answer' | 'picked'>, { own }: { readonly own: boolean }): boolean =>
  card !== undefined && (card.kind === 'permission' ? answersCard(card, answer) : (picked ?? [answer]).every((a) => card.options.includes(a))) && !(card.toWorker === true && own && card.here !== true);
/** Each attachment's lines in flight, whichever of its tables took them. */
const lines = new WeakMap<Booted, { n: number }>();

export const handlersFor = (b: Booted): { handlers: Map<string, Handler>; isBusy: () => boolean } => {
  b.bus.subscribe((e) => { if (REPO_CHANGES.has(e.type) && b.repo !== '') forgetRepo(b.repo); });
  const { front, asker, store } = b; const logins = (): ReturnType<typeof front.logins> => front.logins(); logins();
  // Every path here is this attachment's repo: one daemon serves several, and its own cwd is only one of them. On no
  // repo at all, a call that is about one says so, in the words the pool says it.
  const inRepo = <T>(then: (root: string) => Promise<Result<T, string>>): Promise<Result<T, string>> => (b.repo === '' ? Promise.resolve(err(NOT_A_REPO)) : then(b.repo));
  // The lines answering or waiting their turn: `status.busy` until the last of them is answered — counted by attachment,
  // so the table built again for a folder grown into a repo still counts the line answering on this one (`serve.ts`).
  const turns = lines.get(b) ?? { n: 0 }; lines.set(b, turns);
  // Whose words these are: the person's own at a terminal the daemon checked, else somebody else's.
  const heardFrom = async (who: Asked | undefined): Promise<Heard> => { const by = await who?.(); return by === 'here' ? asItIs : front.heard(by ?? 'phone'); };
  const handlers = new Map<string, Handler>([['front.tools', frontToolsHandler(b)]]);
  handlers.set('status', () => Promise.resolve(ok({ build: buildStamp(), day: { spentUsd: billedToday(store, Date.now()), ceilingUsd: front.settings.fleet().view.limits.dayUsd }, candidate: front.candidate, prefixHash: front.prefixHash, busy: turns.n > 0 || front.owning(), bootAt: BOOT_AT, work: workNow(store, { folder: b.folder, since: BOOT_AT }), pending: asker.pending(), waiting: front.waiting(), quota: b.quota?.view() ?? {}, card: compileMemory(store, b.repo).card, adapters: b.adapters, terminals: b.terminals, theme: b.theme(), relay: relayReach().up, phone: relayReach().phone, effort: b.tasks.effort() ?? OWN_EFFORT, profile: b.tasks.profile(), shadow: b.tasks.shadow(), ...(b.sizes.read() === null ? {} : { sizes: b.sizes.read() }), browser: browserLink()?.status(), ready: readyGoals(store, b.repo), asks: goalAsks(store, b.repo), update: updatePill()?.shown() ?? null })));
  // **A second line waits its turn**: the front's lane answers them one at a time, in the order they came. Refused only past
  // `FRONT.linesWaiting` waiting for the conversation (`front-lane.ts FULL`); an action never waits, so none is refused. A client says that refusal itself (`saidOnTheBus`).
  handlers.set('turn.run', async (params, signal, asked, typedIn) => {
    const p = turnParams.safeParse(params); if (!p.success) return err('turn.run needs {input}');
    // The repo the line was kept under is the one it came in on: a folder can grow into a repo while the line answers.
    const repo = b.repo; turns.n += 1;
    try {
      // Sent pictures become the mentions a dropped one is (`sent-pictures.ts`), before the line waits its turn; a window of Briefy's here (the panel) is held to its socket's cap, any other to the relay's. No pictures, no wait.
      const who = named(p.data) ? undefined : await asked?.(), terminal = who === 'here' ? await typedIn?.() : undefined;
      const line = p.data.images === undefined ? ok(p.data.input) : await withSentPictures(paths.home, p.data.input, p.data.images, { cap: pictureCap(who) }); if (!line.ok) return line;
      const r = await front.run(line.value, { ...lineSaid(p.data, who), terminal, ...(signal === undefined ? {} : { signal }) });
      return r.ok ? withRequestGoal(store, repo, p.data.ref, frontRequestValue(r.value)) : r;
    } finally { turns.n -= 1; }
  });
  // A socket that came back for its line (`turn-join.ts`): the line's own answer, never the line run again.
  handlers.set('turn.join', taking(joinParams, 'turn.join needs {ref}', async (p) => { const r = await front.join(p.ref); return r.ok ? withRequestGoal(store, b.repo, p.ref, frontRequestValue(r.value)) : r; }));
  handlers.set('turn.steer', steerHandler(front.steer)); handlers.set('turn.unsteer', steerHandler(front.unsteer));
  // The picker row that stands for a role's model: the candidate itself for the roles that call from the daemon,
  // the row that runs it for the roles that spawn (`rowOfWorker`); '' when no row does.
  handlers.set('front.list', async (_params, _signal, who) => { void who?.().then((w) => { if (w === 'here') front.expects(); }); const [config, usage] = await Promise.all([readConfig(paths.config), nativeUsage()]); const known = logins(), fronts = withTaskRows(b.auth, front.list(), known), windows = await servedWindows(fronts);
    return ok({ notice: nativePickerNotice(b.auth, { enabled: config.nativeCodex.enabled }, fronts), chosen: rolesIn(config, b.folder)['front'] !== undefined, fronts: fronts.map((f) => ({ ...f, paid: frontPaid(f, known[f.id] ?? known[cliRowOf(f.id)]), ...frontAllowance(f), ...(known[f.id] !== undefined ? { login: known[f.id] } : {}), ...(windows.has(f.id) ? { window: windows.get(f.id) ?? null } : {}) })), roles: b.tasks.roles().map((r, _i, rows) => ({ ...r, said: reasonOf(r, rows), front: spawns(r.role) ? rowOfWorker(fronts, r.model) : r.model })), keys: withSpend(keyRows(), store), ...tasksHere({ assign: b.assign }), workers: workerFaces().map(({ id, name, mark, paid }) => ({ id, name, mark, paid })), nativeUsage: usage }); });
  handlers.set('role.set', roleSet(b, front));
  handlers.set('front.select', taking(frontParams, 'front.select needs {id}', (p) => front.select(p.id, { fresh: p.fresh === true, unasked: p.unasked === true, queued: p.queued === true })));
  // The board beside the Briefy tab reads this repo's pull requests (2026-09-24); read-only, the watch's own rows.
  handlers.set('prs.list', () => Promise.resolve(mapErr(shownPrs(store, b.repo), (e) => e.message)));
  handlers.set('goals.list', () => Promise.resolve(mapErr(store.goals(), (e) => e.message)));
  // The same re-check `/recheck gN` makes (S151/S178): a failed goal's own checks again, nothing new filed.
  handlers.set('goal.recheck', taking(goalParams, 'goal.recheck needs {goalId}', (p) => b.tasks.recheck(p.goalId)));
  // Only the turn the person saw stops (front-door E2): ten ^C on 2026-10-27 each stopped whichever line had just begun.
  handlers.set('turn.cancel', taking(cancelParams, STOP_NAMES_TURN, (p) => ok(front.cancel(undefined, p.turnId))));
  // `/clear` (task row 104): a new conversation, here and on every client standing in this folder.
  handlers.set('chat.clear', () => front.clear().then(() => ok('')));
  // Walked on the diff reader's thread, not the loop (`diff-hub.ts`): every other call is answered meanwhile.
  handlers.set('repo.files', () => inRepo((root) => filesOff(root, FILES_LIMIT)));
  handlers.set('chat.list', (params) => Promise.resolve(chatsListed(store, bornAt(b.folder), params)));
  handlers.set('chat.open', taking(chatOpenParams, 'chat.open needs {id}', (p) => chatOpened({ store, at: bornAt(b.folder), waiting: () => b.front.waiting().length, reread: b.front.reread }, p.id)));
  handlers.set('chat.usage', (params) => Promise.resolve(chatUsageSaid(store, { repo: b.repo, start: sinceStart(store, b.folder) }, params)));
  handlers.set('transcript.tail', (params) => {
    const p = tailParams.safeParse(params ?? {});
    return Promise.resolve(p.success ? mapErr(recentIn(store, { types: REPLAYED_EVENTS, limit: p.data.limit }, sinceStart(store, b.folder)), (e) => e.message) : err('transcript.tail needs {limit?}'));
  });
  handlers.set('task.tell', taking(tellParams, 'task.tell needs {taskId, text}', async (p, who) => (await heardFrom(who))(p.taskId, () => b.tasks.tell(p.taskId, p.text))));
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
  handlers.set('task.keys', taking(keysParams, 'task.keys needs {taskId} and its keys as base64 data or as bytes of text', async (p, who) => { const elsewhere = (await who?.()) !== 'here'; return (await heardFrom(who))(p.taskId, () => b.tasks.keys(p.taskId, keysIn(p), { elsewhere })); }));
  handlers.set('task.resize', taking(resizeParams, 'task.resize needs {taskId, cols, rows}', (p) => b.tasks.resize(p.taskId, { cols: p.cols, rows: p.rows })));
  handlers.set('task.pause', taking(taskParams, 'task.pause needs {taskId}', (p) => b.tasks.pause(p.taskId, undefined, 'user')));
  handlers.set('task.kill', taking(taskParams, 'task.kill needs {taskId}', (p) => b.tasks.kill(p.taskId)));
  handlers.set('task.first', taking(taskParams, 'task.first needs {taskId}', (p) => b.tasks.first(p.taskId)));
  handlers.set('memory.why', taking(whyParams, `memory.why needs {query} under ${String(MEMORY.textMax)} bytes — ask it in a line, or give it the id`, (p) => {
    const record = whyOf(store, p.query, b.repo);
    return record === null ? err(`nothing kept matches "${p.query}"`) : ok(record);
  }));
  handlers.set('memory.list', (params) => {
    const p = memoryParams.safeParse(params ?? {});
    const kind = asKind(p.success ? p.data.kind : '');
    return Promise.resolve(ok(listMemories(store, { repo: b.repo, ...(kind === null ? {} : { kind }) })));
  });
  handlers.set('memory.forget', taking(forgetParams, 'memory.forget needs {id}', (p) => b.curator.forget(p.id)));
  // The two reads behind the `/memory` and `/checks` screens. The commands answer with text, for a client with no screens.
  handlers.set('grants.list', () => {
    const rows = store.grants(b.repo);
    return Promise.resolve(rows.ok ? ok(rows.value.map((g) => ({ id: g.id, tool: g.tool, target: g.target, state: grantState(g, Date.now()), used: g.used }))) : err(rows.error.message));
  });
  handlers.set('grant.revoke', taking(grantParams, 'grant.revoke needs {id}', (p) => mapErr(store.revokeGrant(p.id, Date.now()), (e) => e.message)));
  handlers.set('checks.get', () =>
    inRepo(async (root) => {
      const declared = await declaredChecks(root, '');
      return ok({ path: join(root, DECLARATION), source: declared.source, note: declared.note, declared: [...declared.checks], policy: await declaredPolicy(root) });
    }),
  );
  handlers.set('task.review', taking(reviewParams, 'task.review needs {taskId}', (p) => b.tasks.review(p.taskId, p.again)));
  handlers.set('task.pin', taking(pinParams, 'task.pin needs {target, adapter?}', async (p, who) => pinHeard(await heardFrom(who), b.tasks)(p.target, p.adapter)));
  handlers.set('profile.get', () => Promise.resolve(ok(b.tasks.profile())));
  // The cockpit's dragged edges, kept per folder (T20): what `status` answers the next client that attaches here.
  handlers.set('cockpit.sizes', taking(cockpitSizes, 'cockpit.sizes needs {sidebar?, dock?, diff?, tree?, agents?}: positive integers, a split tree with shares in 0..1, and {task, label} tabs', async (p) => {
    await b.sizes.keep(p);
    return ok(true);
  }));
  // The user takes the switch with the rate on screen: the only way shadow ends (`shadow.ts dialledIn`).
  handlers.set('profile.confirm', async (_params, _signal, who) => b.tasks.confirmFullAuto({ here: await who?.() === 'here' }));
  handlers.set('profile.set', taking(profileParams, 'profile.set needs {profile}', async (p, who) => {
    // Moved at once, for the calls behind this one; whose move it was takes asking the connection.
    b.tasks.setProfile(p.profile);
    const moves = b.tasks.dialMoves();
    if (await who?.() === 'here' && b.tasks.dialMoves() === moves) b.tasks.setProfile(p.profile, { here: true });
    return ok(p.profile);
  }));
  const byTask = (name: string, fn: (taskId: string, off: Off) => Promise<Result<unknown, string>> | Result<unknown, string>): void => { handlers.set(name, taking(taskParams, `${name} needs {taskId}`, (p, who, _terminal, signal) => fn(p.taskId, callCut(who, signal)))); };
  byTask('task.diff', (id) => inRepo((root) => diffOf(store, root, id, 'shown'))); const preview = mergePreview();
  byTask('task.conflicts', (id) => inRepo(async (root) => ok({ said: await conflictsAhead(store, root, id, preview) })));
  // A worker's pane for a client that was not there when it ran, and, a page at a time, what it scrolled back past.
  // Its tape read on the jobs thread first (scale step 1): the page is then read here from what the thread decoded.
  handlers.set('task.timeline', taking(timelineParams, 'task.timeline needs {taskId}', async (p) => {
    await warmTape(store, p.taskId);
    return mapErr(store.events(p.taskId, WORKER.timelineEvents, TIMELINE_EVENTS, p.before), (e) => e.message);
  }));
  byTask('task.merge', (id, off) => inRepo((root) => mergeTask({ store, bus: b.bus, asker, reviewing: b.tasks.reviewing }, root, id, { off })));
  byTask('task.pr', (id, off) => inRepo((root) => prTask({ store, asker, bus: b.bus, off }, root, id)));
  byTask('task.report', (id) => reportSaid(store, id));
  // What the board row does not carry, as data and never through `task.hunks`, which runs a diff first: what the review
  // found, where the row's `report` is the worker's own, and what each worker of the task cost, where its `costUsd` is
  // the whole task's.
  for (const [name, read] of [['task.findings', findingsOf], ['task.cost', taskCost]] as const) byTask(name, (id) => ok(read(store, id)));
  byTask('task.drop', (id, off) => dropTask({ store, bus: b.bus, tasks: b.tasks, asker: b.asker, off }, id));
  // `remove from the crew` in the row menu, `^A X` on the row: an agent's room is closed for good first.
  byTask('task.remove', (id) => removeRow({ store, bus: b.bus, ...(b.tasks.roomClose === undefined ? {} : { close: b.tasks.roomClose }) }, id));
  byTask('task.revert', (id, off) => inRepo((root) => revertMerge({ store, bus: b.bus, asker, off }, root, id)));
  // The change one piece at a time, and taking one back: what the review pane steps through (`diff-pane.ts`).
  handlers.set('task.hunks', paneHandler({ store, bus: b.bus, inRepo }));
  handlers.set('task.reject', taking(hunkParams, 'task.reject needs {taskId, file, lines}', async (p, who) => (await heardFrom(who))(p.taskId, () => inRepo((root) => rejectHunk({ store, bus: b.bus }, root, p.taskId, { file: p.file, lines: p.lines })))));
  // `x` in the review pane: the finding on the hunk you are on, and the reason you typed; `/dismiss` calls the same.
  handlers.set('task.dismiss', taking(dismissParams, 'task.dismiss needs {taskId, at, why}', async (p, who) => ok(dismissFinding({ store, curator: b.curator, heard: await heardFrom(who) }, p.taskId, p.at, p.why))));
  handlers.set('memory.restore', taking(restoreParams, `memory.restore needs {text, kind}, and text under ${String(MEMORY.textMax)} bytes — ${ONE_FACT}`, async (p, who) => {
    // Only where the person puts it back themselves is it theirs again, and only their word says what recorded it.
    const here = await who?.() === 'here';
    return mapOk((p.owner === true && here ? forOwner(b.curator, store) : b.curator).propose({ text: p.text, kind: asKind(p.kind) ?? 'project', tags: [], source: here ? p.source : 'undo', here: p.here, theirs: true, ...(p.kept === 'here' ? {} : { before: true }) }), () => `remembered again: ${p.text}`);
  }));
  handlers.set('task.resume', taking(taskParams, 'task.resume needs {taskId}', (p) => b.tasks.resume(p.taskId, undefined, undefined, true)));
  handlers.set('task.events', taking(taskEventsParams, 'task.events needs {taskId}', (p) => mapErr(store.events(p.taskId, TASK_EVENT_LIMIT, p.types, p.before), (e) => e.message)));
  // The kernel resolves the directory, and the resolved one is written into: what was checked is what is written to. What
  // it is told is what the work it is for is told.
  handlers.set('rules.write', taking(rulesParams, 'rules.write needs {dir}', async (p) => {
    const dir = await realDirIn(paths.worktrees, p.dir);
    if (dir === '') return err(`rules.write only writes under ${paths.worktrees}`);
    // `writeRulesFiles` opens O_NOFOLLOW: a rules file that is a symlink is refused with ELOOP, said in words.
    return mapErr(await writeRulesFiles(compileMemory(toldIn({ store, repo: b.repo, ownContext: b.front.ownContext }, dir), b.repo), dir, basename(b.repo)), (e) => (e.message.startsWith('ELOOP') ? 'a rules file in that worktree is a symlink; Briefy writes only its own files there, so it left it alone' : e.message));
  }));
  // `^Z` (`undo-door.ts`), and the one inverse that is a door of its own: a line you sent, taken back whole.
  handlers.set('undo', undoHandler(b, handlers));
  // …and the chat's `act undo` is this same handler (`boot.ts undo`): one undo, whether keyed or asked for in words.
  if (b.undoTo !== undefined) b.undoTo.current = handlers.get('undo') ?? null;
  handlers.set('line.undo', lineUndo(b));
  handlers.set('chat.unedit', (params) => Promise.resolve(putBack(params, b.bus)));
  handlers.set('chat.unrun', (params) => putProjectBack(params, b.bus));
  // `^Z` on an answer the supervisor gave a worker instead of asking you (part E item 3). The whole of what a
  // reversal *is* lives in `harness/answerer.ts`; this is the terminal path to it, which is all a handler is.
  handlers.set('decision.reverse', taking(taskParams, 'decision.reverse needs {taskId}', async (p, who) => {
    // The task's own decisions, every one: a busy log elsewhere never hides one still inside its window.
    const tail = store.events(p.taskId, Number.MAX_SAFE_INTEGER, ['decision.made', 'decision.reversed']);
    if (!tail.ok) return err(`nothing was withdrawn: the decisions of #${p.taskId} could not be read (${tail.error.message})`);
    return (await heardFrom(who))(p.taskId, () => reverseDecision({ tail: tail.value, taskId: p.taskId, now: Date.now(), bus: b.bus, tell: (taskId, text, by) => b.tasks.tell(taskId, text, by) }));
  }));
  // `^Z` after `/repo archive` or `/repo remove` (E7): the row comes back. Archiving wrote two fields of one
  // config file, so this writes them the other way round — no path on disk is opened by either direction.
  handlers.set('repo.restore', taking(repoPathParams, 'repo.restore needs {path}', async (p) => {
    const wasOut = await b.elsewhere.restore(p.path);
    b.bus.emit({ type: 'repo.joined', path: p.path, name: basename(p.path) || p.path });
    // The chat only where the row really was out: a folder added back by hand since has a conversation of its own now.
    if (wasOut) chatBack(b.bus, p.path, p.chat);
    return ok(restoreLine(b, p.path));
  }));
  // `^Z` after a set-aside (`renew.ts`): the old rows come back to this folder. The store's view is scoped for
  // reads, and the move is a write across the two keys, which the scoped store carries through unchanged.
  handlers.set('repo.renew.undo', taking(renewUndoParams, 'repo.renew.undo needs {path, previous}', (p) => ok(renewUndo({ shared: store, bus: b.bus }, p))));
  // A line begun in the composer (task row 128): an agent warmed for the task it may file, never one held at boot.
  handlers.set('draft.begun', () => {
    b.tasks.warm();
    return Promise.resolve(ok('warming'));
  });
  // Your own checkout, for the pane that keeps you out of a second terminal (§12 phase 4): read on the diff reader's
  // thread, in the repo's line at git (`diff-hub.ts`).
  handlers.set('repo.state', () => inRepo(stateOff));
  handlers.set('repo.read', taking(readParams, 'repo.read needs {path}', (p) => inRepo((root) => readPreview(root, p.path))));
  // Which plan document the card that is up belongs to, so `^G` opens the right file (§12 phase 3).
  handlers.set('plan.file', taking(planFileParams, 'plan.file takes {goalId?}', (p) => {
    const goals = store.goals();
    if (!goals.ok) return err(goals.error.message);
    const waiting = goals.value.find((g) => g.state === 'awaiting' && g.id === (p.goalId ?? g.id));
    return waiting === undefined ? err('no plan is waiting for you') : ok(planPath(waiting.id, waiting.line));
  }));
  handlers.set('rules.export', () => inRepo(async (root) => mapErr(await exportManagedSection(compileMemory(store, b.repo), root, basename(root)), (e) => e.message)));
  handlers.set('question.answer', taking(answerParams, 'question.answer needs {questionId, answer}', async (p, who, typedIn, signal) => {
    // Words typed on the card are a line of whoever sent them, as `turn.run` takes theirs.
    const by = await who?.(), sent = await saidOn(p, by, { typedIn, cut: who === undefined ? signal : undefined });
    const heard = await heardFrom(who), open = () => asker.pending().find((q) => q.questionId === p.questionId), card = open(); if (p.picked !== undefined && card !== undefined && card.several !== true) return err(NOT_SEVERAL);
    const about = [card].flatMap((q) => [q?.taskId, q?.goalId]).find((id) => id !== undefined && id !== '');
    const from = who === undefined ? await signerOf(store, p, card) : undefined;
    const close = (): Result<true, string> => { const no = notAnswered(by, open(), from); return no !== null ? err(no) : asker.answer(p.questionId, p.answer, by === 'here' ? by : who === undefined ? 'phone' : 'owner', { off: callCut(who, signal), sent, picked: p.picked, from }) ? ok(true) : err(closedLine(asker.closed(p.questionId))); };
    // Any answer that is input is heard for the work first, which takes down the prompt of an agent that moves: the text then goes to the one after it.
    return about === undefined || by === 'child' || onlyPicked(card, p, { own: front.ownContext(about) }) ? close() : heard(about, () => (card?.kind === 'permission' && open() === undefined ? mapOk(b.tasks.tell(about, p.answer), () => `#${about} is starting again in the sandbox with your text`) : close()));
  }));
  // **Why a card closed** (row 41), for a client that saw it come down with no answer of its own — `briefy say --wait`
  // at a card: the sentence a late answer is refused with (`ask.ts closedLine`), and never a guess at it.
  handlers.set('question.why', taking(cardParams, 'question.why needs {questionId}', (p) => (asker.pending().some((q) => q.questionId === p.questionId) ? err('that card is still open') : ok(closedLine(asker.closed(p.questionId))))));
  handlers.set('study.get', studyGet({ store, repo: b.repo, places: b.elsewhere.places }));
  for (const [name, answer] of [...settingsHandlers(b), ...roomHandlers(b, heardFrom), ...boardHandlers(store, b.repo, b.tasks.roomMeter, { pending: () => asker.pending(), reviewing: b.tasks.reviewing, tab: b.tasks.roomTab }), ...resumeHandlers(store, b), ...requestHandlers(store, b.repo, { holds: front.holdsRequest }), ...imageHandlers({ store, drops: join(paths.home, 'drops') }, b.repo)]) handlers.set(name, answer);
  return { handlers, isBusy: () => turns.n > 0 };
};

