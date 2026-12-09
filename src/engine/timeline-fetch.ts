// A worker's pane read back from the store (2026-09-25, the owner's #83). The pane is drawn from the live stream,
// and the connect's replay leaves the per-second stream out on purpose (`transcript.tail`), so a client that was not
// there when a worker ran — a restart, a reconnect, a switch back — drew `nothing yet` over every call the store
// kept. Each task on screen is read back once per attachment. What arrives while a read is out is held here and
// folded with it by `seq` (`withHistory`): the frame's batch can fold a live event before the answer lands, or after.
// What was read and heard is kept as the task's window, which a pane scrolled to its top pages back through
// (`timeline-pages.ts`).
import { WORKER } from '../core/budgets.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import type { Client } from '../ui/client.js';
import { tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import { isTimeline, withHistory, type Watched } from '../ui/screens/live-worker.js';
import { oncePerAttachment } from './attached-reads.js';
import { aheadKept } from './read-ahead.js';
import { heard, pager, readTimeline, type PageDeps, type Window } from './timeline-pages.js';
import { boardReportParams, boardReportResult } from '../core/rpc.js';
import type { TaskNode, Tree } from '../ui/tree.js';
import { replaceTask } from '../ui/tree-board.js';
import { canonicalNote, reportReady } from '../ui/screens/worker-report.js';
import { without } from '../ui/screens/worker-streamed.js';
import { err, ok, type Result } from '../core/result.js';

type Reads = { readonly tree: Tree; readonly attached: object; readonly attached_seq: number; readonly ui: { readonly cockpit: Cockpit; readonly selected: string | null }; readonly watched: Watched };
type Deps = {
  readonly client: Pick<Client, 'call' | 'onEvent'>;
  readonly state: () => Reads;
  readonly setWatched: (w: Watched) => void;
  readonly setTree: (tree: Tree) => void;
  readonly say: (text: string) => void;
  readonly changed: () => void;
} & Pick<PageDeps, 'rooms' | 'patch'>;

/** The tasks on screen: every pane of the tab you are on, the board's peek, and the selection. */
const shownOf = (st: Reads): readonly string[] =>
  [...new Set([...Object.values(tabOf(st.ui.cockpit).panes).map((p) => p.subject), st.ui.selected, st.ui.cockpit.boardView?.peek ?? null])].filter((id): id is string => id !== null);

/** Raw history belongs to the current selection and every open pane, even on a hidden tab. */
const retainedOf = (st: Reads): ReadonlySet<string> => new Set([
  ...shownOf(st),
  ...[st.ui.cockpit.briefy, ...st.ui.cockpit.tabs].flatMap((tab) => Object.values(tab.panes).flatMap((p) => p.subject === null ? [] : [p.subject])),
]);

type Out = { readonly taskId: string; readonly win: Window; taken: boolean };
type Held = { readonly windows: number; readonly raw: number; readonly reads: number; readonly buffered: number };

const eventsOf = (raw: readonly unknown[]): readonly Stamped[] => raw.flatMap((e) => { const p = stampedSchema.safeParse(e); return p.success ? [p.data] : []; });
const runOf = (task: TaskNode): string => JSON.stringify([task.startedAt, task.endedAt, task.workers, task.state]);
type ReportRead = { readonly run: string };

const reportBody = (task: TaskNode, raw: unknown): Result<string | null, string> => {
  const body = boardReportResult.safeParse(raw);
  if (!body.success) return err('invalid report response');
  if (body.data === null || body.data === '') return ok(body.data);
  const report = canonicalNote(task, body.data)?.report;
  return report?.summary.trim() ? ok(body.data) : err('invalid report response');
};

/** `run` after every change; `ahead` reads a task's page before it is shown (`read-ahead.ts`). */
export const timelineEffect = (d: Deps): { readonly run: () => void; readonly ahead: (taskId: string) => void; readonly held: () => Held } => {
  /** One entry per read in flight: its task, and what arrived for it since the read went out. */
  const out = new Set<Out>();
  const windows = new Map<string, Window>();
  /** Pages read ahead of a ⏎, each with what arrived for it since it went out: held in `out` until taken or let go. */
  const retire = (held: Out): void => {
    out.delete(held);
    held.win.raw.length = 0;
  };
  const early = aheadKept<{ readonly held: Out; readonly answer: ReturnType<typeof readTimeline> }>((k) => { retire(k.held); });
  let on = d.state().attached_seq;
  let owners = retainedOf(d.state());
  // Pictures are live facts: task.timeline cannot reload them. Keep their existing per-task cap.
  const releaseHistory = (retained: ReadonlySet<string>): void => {
    const before = d.state().watched;
    let watched = before;
    for (const id of owners) if (!retained.has(id)) watched = {
      ...watched,
      calls: without(watched.calls, id),
      ...(watched.pages === undefined ? {} : { pages: without(watched.pages, id) }),
    };
    if (watched !== before) d.setWatched(watched);
  };
  const sync = (): void => {
    const st = d.state();
    const moved = on !== st.attached_seq;
    if (moved) {
      early.clear();
      for (const held of out) retire(held);
      on = st.attached_seq;
    }
    const retained = retainedOf(st);
    // A move has already installed another project's snapshot; old owners cannot prune it.
    if (!moved) releaseHistory(retained);
    owners = retained;
    timeline.retain(retained);
    for (const [id, win] of windows) if (moved || !retained.has(id)) {
      win.raw.length = 0;
      windows.delete(id);
    }
    for (const held of out) if (held.taken && !retained.has(held.taskId)) retire(held);
  };
  d.client.onEvent((e) => {
    if (!isTimeline(e)) return;
    sync();
    for (const read of out) if (read.taskId === e.taskId) heard(read.win, e, { paged: false });
    const win = windows.get(e.taskId);
    if (win !== undefined) heard(win, e, { paged: d.state().watched.pages?.[e.taskId] !== undefined });
  });
  const holding = (taskId: string, o: { readonly taken: boolean }): Out => ({
    taskId, taken: o.taken, win: { raw: [], out: false, first: false, cut: false },
  });
  const ahead = (taskId: string): void => {
    sync();
    const seq = d.state().attached_seq;
    if (shownOf(d.state()).includes(taskId) || windows.has(taskId) || early.has(taskId, seq)) return;
    const held = holding(taskId, { taken: false });
    out.add(held);
    early.put(taskId, seq, { held, answer: readTimeline(d, { taskId }, seq) });
  };
  const read = (taskId: string, seq: number): void => {
    const kept = early.take(taskId, seq);
    const held = kept?.held ?? holding(taskId, { taken: true });
    held.taken = true;
    out.add(held);
    void (kept?.answer ?? readTimeline(d, { taskId }, seq)).then((read) => {
      sync();
      const current = out.delete(held) && seq === d.state().attached_seq;
      // No answer is not asked again until the next attachment.
      if (!current || read === null) { retire(held); return; }
      const win: Window = { raw: [...eventsOf(read)], out: false, first: read.length < WORKER.timelineEvents, cut: false };
      for (const e of held.win.raw) heard(win, e, { paged: false });
      retire(held);
      windows.set(taskId, win);
      d.setWatched(withHistory(d.state().watched, taskId, win.raw));
      d.changed();
    });
  };
  const timeline = oncePerAttachment({ seq: () => d.state().attached_seq, wanted: () => shownOf(d.state()), read });
  const paging = pager({ ...d, eventsOf, latest: (taskId) => { windows.delete(taskId); read(taskId, d.state().attached_seq); } }, windows);
  let reports: { readonly seq: number; readonly attached: object | null; readonly asked: Map<string, ReportRead> } = { seq: -1, attached: null, asked: new Map() };
  const report = (task: TaskNode, from: Reads, ticket: ReportRead): void => {
    const params = boardReportParams.safeParse({ id: task.taskId });
    if (!params.success) {
      d.say('Report could not be read: board.report needs {id}');
      return;
    }
    void d.client.call('board.report', params.data).then((r) => {
      const now = d.state();
      const current = now.tree.tasks[task.taskId];
      if (now.attached_seq !== from.attached_seq || now.attached !== from.attached || reports.asked.get(task.taskId) !== ticket || current === undefined || runOf(current) !== ticket.run) return;
      const body = r.ok ? reportBody(task, r.value) : r;
      if (!body.ok) {
        d.say(`#${task.taskId}'s report could not be read: ${body.error}`);
        return;
      }
      d.setTree({ ...now.tree, tasks: replaceTask(now.tree.tasks, task.taskId, { ...current, report: body.value }) });
      d.changed();
    });
  };
  const run = (): void => {
    sync();
    timeline();
    paging();
    const st = d.state();
    if (reports.seq !== st.attached_seq || reports.attached !== st.attached) reports = { seq: st.attached_seq, attached: st.attached, asked: new Map() };
    const shown = new Set(shownOf(st));
    for (const id of reports.asked.keys()) if (!shown.has(id)) reports.asked.delete(id);
    // A cached body never skips the canonical read. Metadata landing on a restored folder is a fresh read too.
    for (const id of shown) {
      const task = st.tree.tasks[id];
      if (!reportReady(task)) continue;
      const run = runOf(task);
      if (reports.asked.get(id)?.run === run) continue;
      const ticket = { run };
      reports.asked.set(id, ticket);
      report(task, st, ticket);
    }
  };
  return {
    run, ahead,
    held: () => ({
      windows: windows.size,
      raw: [...windows.values()].reduce((n, win) => n + win.raw.length, 0),
      reads: out.size,
      buffered: [...out].reduce((n, held) => n + held.win.raw.length, 0),
    }),
  };
};
