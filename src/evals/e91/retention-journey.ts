// E91's many-task journey at the existing session/effects boundary. Selection and pane focus are explicit
// fixture transitions, including transcript focus. No frame or answer history is kept. This is not evidence
// that a terminal key can reach the transcript; it exercises the same boundary as effects.test.ts.
import type { Session } from '../../engine/session.js';
import type { Effects } from '../../engine/effects.js';
import { BOARD_TABS, boardLocalTo, boardTabOf, dropTab, focusPane, gotoTab, newTab, selectBoardTab, tabOf, DIFF_PANE } from '../../ui/cockpit-tree.js';
import type { RetentionStep } from './retention-load.js';
import type { retentionWire } from './retention-wire.js';
import { retentionOwnership, type RetentionOwnership } from './retention.js';

type Controls = Pick<ReturnType<typeof retentionWire>, 'count' | 'hold'>;
type RetentionTurn = Pick<RetentionStep, 'turn' | 'project' | 'phase' | 'taskId' | 'visitTaskId' | 'token'>;
const MAX_TABS = 32;
const PRESSURE_READS = 8;
export type Journey = {
  readonly s: Session;
  readonly fx: Effects;
  readonly wire: Controls;
  /** Scalar census only; the host also observes the effects' actual private owner counts. */
  readonly observe?: () => RetentionOwnership;
  /** Let real answers and frames settle; failure must reject, never turn into a successful observation. */
  readonly settle: (ready: () => boolean) => Promise<void>;
};
export type Visit = {
  readonly taskId: string;
  readonly tabs: number;
  readonly lazyFile: string;
  readonly closedTab: string;
  /** A held payload after closure is observed, not repaired, by the unpatched baseline. */
  readonly closedPayload: boolean;
  readonly pressure: readonly Pressure[];
  readonly ownership: RetentionOwnership;
};

type Pressure = {
  readonly method: 'task.hunks' | 'task.timeline';
  readonly held: number;
  readonly pending: number;
  readonly closedPayloads: number;
  readonly settledPending: number;
  readonly before: RetentionOwnership;
  readonly waiting: RetentionOwnership;
  readonly closed: RetentionOwnership;
  readonly settled: RetentionOwnership;
};
const ownership = (o: Journey): RetentionOwnership => o.observe?.() ?? retentionOwnership(o.s.state());
const pendingReads = (wire: Controls, method: string): number => {
  const { calls, answers } = wire.count(method);
  return calls - answers;
};

const transientTabs = (s: Session, width: number): readonly string[] => {
  const tabs: string[] = [];
  for (let n = 0; n < width; n += 1) {
    s.patch({ cockpit: newTab(s.state().ui.cockpit) });
    tabs.push(tabOf(s.state().ui.cockpit).id);
  }
  return tabs;
};
type ReturnTo = { readonly selected: string | null; readonly tab: string };
const closeTabs = (s: Session, tabs: readonly string[], previous: ReturnTo): void => {
  let cockpit = s.state().ui.cockpit;
  for (const id of tabs) {
    const at = cockpit.tabs.findIndex((tab) => tab.id === id);
    if (at >= 0) cockpit = dropTab(cockpit, at);
  }
  const n = previous.tab === cockpit.briefy.id ? 0 : cockpit.tabs.findIndex((tab) => tab.id === previous.tab) + 1;
  s.patch({ selected: previous.selected, cockpit: gotoTab(cockpit, n) });
};
const loadLazyFile = async ({ s, fx, settle }: Journey): Promise<string> => {
  const files = s.state().extra.diff?.files ?? [];
  const file = files.find((f) => !s.state().extra.diff?.loaded?.includes(f.file)) ?? files.at(-1);
  if (file === undefined) throw new Error('retention: the seeded change has no lazy file to visit');
  s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { selected: file.file, top: 0 }) });
  fx.run();
  await settle(() => s.state().extra.diff?.loaded?.includes(file.file) === true);
  return file.file;
};

/** Keep real RPC answers pending while owners change. A resize invalidates every earlier diff generation;
 *  distinct open tabs retain timeline windows until closure. The gate holds promises, never an answer list. */
const pressureReads = async (o: Journey, method: Pressure['method']): Promise<Pressure> => {
  const { s, fx, wire, settle } = o;
  const cockpit = s.state().ui.cockpit;
  const open = new Set([s.state().ui.selected, ...[cockpit.briefy, ...cockpit.tabs]
    .flatMap((tab) => Object.values(tab.panes).map((pane) => pane.subject))]);
  const subjects = Object.keys(s.state().tree.tasks).filter((id) => !open.has(id)).slice(0, PRESSURE_READS);
  if (subjects.length === 0) throw new Error('retention: pending-read pressure needs task owners');
  const previous = { selected: s.state().ui.selected, tab: tabOf(s.state().ui.cockpit).id };
  const size = s.state().size;
  const before = ownership(o);
  const owned: string[] = [];
  const hold = wire.hold(method, subjects.length);
  let waiting: RetentionOwnership;
  let closed: RetentionOwnership;
  let pending: number;
  let closedPayloads: number;
  try {
    for (const [at, taskId] of subjects.entries()) {
      owned.push(...transientTabs(s, 1));
      s.patch({ selected: taskId, cockpit: selectBoardTab(s.state().ui.cockpit, 'changes') });
      if (method === 'task.hunks') s.set({ size: { ...size, cols: size.cols + at + 1 } });
      fx.run();
      await settle(() => hold.waiting() === at + 1);
    }
    pending = pendingReads(wire, method);
    waiting = ownership(o);
  } finally {
    try {
      closeTabs(s, owned, previous);
      s.set({ size });
      fx.run();
      closed = ownership(o);
      closedPayloads = owned.filter((id) => Boolean(s.state().extra.boardReads?.[id])).length;
    } finally { hold.release(); }
  }
  await settle(() => pendingReads(wire, method) === 0);
  return { method, held: hold.waiting(), pending, closedPayloads, settledPending: pendingReads(wire, method),
    before, waiting, closed, settled: ownership(o) };
};
const phasePressure = async (o: Journey, phase: RetentionStep['phase']): Promise<readonly Pressure[]> => {
  const pressure: Pressure[] = [];
  if (phase === 'saturated') {
    for (const method of ['task.hunks', 'task.timeline'] as const) pressure.push(await pressureReads(o, method));
  }
  return pressure;
};

/** Tab ids are reused after closure. Increasing width exercises historical high-water identities; opening
 *  and immediately closing one tab forever would measure only a single held slot. */
export const retentionVisit = async (o: Journey, turn: RetentionTurn, width = 1): Promise<Visit> => {
  const { s, fx, settle } = o;
  if (!Number.isSafeInteger(width) || width < 1 || width > MAX_TABS) throw new Error(`retention: tab width must be 1–${String(MAX_TABS)}`);
  if (s.state().tree.tasks[turn.visitTaskId] === undefined) throw new Error(`retention: task ${turn.visitTaskId} is absent from the attached project`);
  const previous: ReturnTo = { selected: s.state().ui.selected, tab: tabOf(s.state().ui.cockpit).id };
  const owned = transientTabs(s, width);
  s.patch({ selected: turn.visitTaskId });
  const opened = tabOf(s.state().ui.cockpit).id;
  let tabs = 0;
  let lazyFile = '';
  try {
    fx.run();
    await settle(() => s.state().extra.diff?.taskId === turn.visitTaskId && s.state().watched.through?.[turn.visitTaskId] !== undefined);
    for (const tab of BOARD_TABS) {
      s.patch({ cockpit: focusPane(selectBoardTab(s.state().ui.cockpit, tab), DIFF_PANE) });
      fx.run();
      await settle(() => boardTabOf(s.state().ui.cockpit) === tab);
      tabs += 1;
      if (tab !== 'changes') continue;
      lazyFile = await loadLazyFile(o);
    }
  } finally {
    closeTabs(s, owned, previous);
    fx.run();
  }
  const closedPayload = Boolean(s.state().extra.boardReads?.[opened]);
  return { taskId: turn.visitTaskId, tabs, lazyFile, closedTab: opened, closedPayload,
    pressure: await phasePressure(o, turn.phase), ownership: ownership(o) };
};

export type TranscriptRace = 'close' | 'reopen' | 'project-switch';
export type RaceObservation = {
  readonly race: TranscriptRace;
  readonly calls: number;
  readonly answers: number;
  readonly origin: string;
  readonly landed: string;
  readonly focus: string;
  readonly pageInstalled: boolean;
  readonly pageRows: number;
};

const openTranscript = ({ s, fx }: Journey): void => {
  s.patch({ focus: 'transcript' });
  fx.run();
};
const closeTranscript = ({ s, fx }: Journey): void => {
  s.patch({ focus: 'input' });
  fx.run();
};

/** The delayed answer is released only after the conflicting transition. Observations are bounded scalars,
 *  never copies of transcript rows, project caches or request payloads that could taint a retaining path. */
export const retentionRace = async (
  o: Journey & { readonly wire: Controls; readonly moveAway: () => Promise<void> },
  race: TranscriptRace,
): Promise<RaceObservation> => {
  if (!['close', 'reopen', 'project-switch'].includes(race)) throw new Error('retention: unknown transcript race');
  const { s, fx, wire, settle } = o;
  closeTranscript(o);
  const origin = s.state().attached.folder;
  const before = wire.count('transcript.tail');
  const hold = wire.hold('transcript.tail');
  try {
    openTranscript(o);
    await settle(() => hold.waiting() === 1);
    closeTranscript(o);
    if (race === 'reopen') {
      openTranscript(o);
      await settle(() => wire.count('transcript.tail').answers > before.answers);
    }
    if (race === 'project-switch') {
      await o.moveAway();
      fx.run();
      if (s.state().attached.folder === origin) throw new Error('retention: project-switch race did not leave its project');
    }
    hold.release();
    await settle(() => wire.count('transcript.tail').answers === wire.count('transcript.tail').calls);
    const state = s.state();
    const after = wire.count('transcript.tail');
    return { race, calls: after.calls - before.calls, answers: after.answers - before.answers, origin,
      landed: state.attached.folder, focus: state.ui.focus, pageInstalled: state.paged !== null, pageRows: state.paged?.length ?? 0 };
  } finally {
    hold.release();
    closeTranscript(o);
  }
};
