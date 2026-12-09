// The existing diff reader, retained per subject. Inner-tab visibility never enters its identity.
import { filesOf, foldKey } from '../ui/screens/diff.js';
import { activeFindings } from '../ui/review.js';
import { boardRegionOf } from '../ui/screens/cockpit-live.js';
import { boardOf, boardSubject } from '../ui/screens/board-model.js';
import { boardTabOf, sizedOf, tabOf, workerOfTab, type Cockpit, type CockpitTab } from '../ui/cockpit-tree.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import type { Session } from './session.js';
import { retainedReads, type Asked } from './attached-reads.js';
import { attachmentReads, boardReadsKept, placeFrame } from './attach.js';
import { diffEffect, diffKey, goalRead } from './diff-fetch.js';
import { openedFolds } from './diff-open.js';
import { boardHasKeys } from '../ui/keymap-board.js';
import { litAhead, litTask } from './read-ahead.js';

type Reading = Extra;

const tabAt = (cockpit: Cockpit | undefined, id: string): CockpitTab | undefined =>
  id === cockpit?.briefy.id ? cockpit.briefy : cockpit?.tabs.find((tab) => tab.id === id);

const ownsReading = (cockpit: Cockpit | undefined, id: string, subject: string | undefined): boolean => {
  const tab = tabAt(cockpit, id);
  if (cockpit === undefined || tab === undefined) return false;
  return id === cockpit.briefy.id || workerOfTab({ ...cockpit, front: false, at: cockpit.tabs.indexOf(tab) }) === subject;
};

const reviewPath = (diff: Reading['diff'], tab: CockpitTab): string | undefined => {
  const ordered = activeFindings(diff?.review?.findings ?? []);
  return ordered[Math.max(0, Math.min(ordered.length - 1, Number(tab.boardLocal?.review?.selected ?? 0)))]?.path;
};
const changesPath = (diff: Reading['diff'], tab: CockpitTab): string | undefined => {
  const files = diff?.files ?? filesOf(diff?.hunks ?? []);
  return files.find((f) => f.file === tab.boardLocal?.changes?.selected)?.file ?? files[0]?.file;
};
const readState = (s: Session, selected: string | null, held: Reading) => {
  const now = s.state();
  const tab = tabOf(now.ui.cockpit);
  const paths = [changesPath(held.diff, tab), reviewPath(held.diff, tab)].filter((path): path is string => path !== undefined);
  const whole = boardTabOf(now.ui.cockpit) === 'changes' && tab.boardLocal?.changes?.whole === true;
  const diffFolds = whole || paths.length === 0 || selected === null ? now.ui.diffFolds : Object.fromEntries(paths.map((path) => [foldKey(selected, path), true]));
  return {
    attached_seq: now.attached_seq, tree: now.tree, size: now.size, theme: now.theme,
    ui: { selected, diffPin: 'on' as const, cockpit: { front: false }, diffFolds },
    extra: held,
  };
};
const applicable = (task: string | undefined): task is string => task !== undefined && task !== '';
const clearReading = (s: Session, id: string): void => {
  const { extra } = s.state();
  if (extra.diff === null && extra.boardReads?.[id] === undefined) return;
  s.setExtra((x) => ({ ...x, diff: null, boardReads: Object.fromEntries(Object.entries(x.boardReads ?? {}).filter(([key]) => key !== id)) }));
};
const needsReading = (s: Session): boolean => {
  const st = s.state();
  return sizedOf(st.ui, st.size.cols).diff;
};

export const boardEffect = (s: Session, o: { readonly client: Parameters<typeof diffEffect>[0]['client']; readonly changed: () => void; readonly asked?: () => Asked<Extra> }): (() => void) & { readonly ahead: (taskId: string) => void; readonly wanted: () => readonly string[]; readonly readers: () => number; readonly counts: ReturnType<typeof retainedReads<Reading>>['counts'] } => {
  const subject = (id: string): string | undefined => {
    const st = s.state();
    const cockpit = st.ui.cockpit;
    const tab = tabAt(cockpit, id);
    if (tab === undefined) return undefined;
    const frame = s.frame();
    const board = boardOf(frame, { focused: false });
    const task = id === cockpit.briefy.id ? undefined : id === tabOf(cockpit).id ? st.ui.selected : workerOfTab({ ...cockpit, front: false, at: cockpit.tabs.indexOf(tab) });
    // A command may select a task before its board row arrives. A row that opens no worker — a goal done and waiting on
    // its merge — still has the reading its id names: taken as no subject, `/diff g1` read the diff and never drew it
    // (the repeat walk, 2026-11-28).
    const opens = boardSubject(board, task, frame)?.opens;
    return (opens === undefined || opens === '' ? task : opens) ?? undefined;
  };
  const { asked: attachment, failed } = attachmentReads(s, o.changed);
  // Subject retention also survives replacing an unnamed worker tab, and keeps the attachment's answer route.
  const tabs = retainedReads<Reading>({
    seq: () => s.state().attached_seq,
    key: (taskId) => {
      const st = s.state();
      const task = st.tree.tasks[taskId];
      const { key } = diffKey(st, taskId);
      return (task === undefined && !goalRead(st.tree, taskId)) || key === '' ? null : { subject: taskId, revision: JSON.stringify([key, task?.review, task?.change]), ...st.size, theme: st.theme };
    },
    initial: (taskId) => {
      const extra = s.state().extra;
      const diff = [extra.diff, ...Object.values(extra.boardReads ?? {})].find((d) => d?.taskId === taskId) ?? null;
      return { ...emptyExtra, diff };
    },
    extra: () => s.state().extra,
    field: () => 'diff',
    showing: (taskId) => subject(tabOf(s.state().ui.cockpit).id) === taskId,
    asked: () => {
      const to = o.asked?.() ?? attachment();
      const { attached, ui: askedUi } = s.state();
      const askedId = tabOf(askedUi.cockpit).id;
      const askedSubject = subject(askedId);
      return { ...to, put: (f) => {
        const st = s.state();
        const here = to.here();
        const cockpit = here ? st.ui.cockpit : st.places[attached.folder]?.cockpit;
        const id = here ? tabOf(st.ui.cockpit).id : askedId;
        if (here ? tabAt(cockpit, id) === undefined : !ownsReading(cockpit, id, askedSubject)) return false;
        const drawn = to.put((x) => {
          const cached = x.boardReads?.[id];
          if (!here && cached !== undefined && cached?.taskId !== askedSubject) return x;
          const held = here ? x : { ...x, diff: cached ?? x.diff };
          const next = f(held);
          if (next === held) return x;
          return next.diff === null ? next : { ...next, boardReads: { ...next.boardReads, [id]: next.diff } };
        });
        const { extra, ui } = s.state();
        if (drawn && extra.diff !== null) {
          const folds = openedFolds(ui.diffFolds, extra.diff.taskId, extra.diff.files ?? filesOf(extra.diff.hunks));
          if (folds !== null) s.patch({ diffFolds: folds });
        }
        return drawn;
      } };
    },
    failed,
  });
  const readers = new Map<string, { readonly folder: string; readonly run: () => void }>();
  let readAhead: { readonly taskId: string; readonly seq: number } | null = null;
  let selectedBoard = boardCheckTask(s)[0] ?? null;
  const followSelection = (): void => {
    const selected = boardCheckTask(s)[0] ?? null;
    if (selected === selectedBoard) return;
    selectedBoard = selected;
    readAhead = null;
  };
  const ready = (taskId: string): boolean => boardTabOf(s.state().ui.cockpit) !== 'board' || (readAhead?.taskId === taskId && readAhead.seq === s.state().attached_seq);
  const wanted = (): readonly string[] => {
    followSelection();
    const taskId = subject(tabOf(s.state().ui.cockpit).id);
    if (taskId !== undefined) return ready(taskId) ? [taskId] : [];
    return readAhead?.seq === s.state().attached_seq ? [readAhead.taskId] : [];
  };
  const showReading = (id: string, taskId: string): void => {
    const { extra } = s.state();
    const reading = extra.diff;
    if (reading?.taskId !== taskId || extra.boardReads?.[id] === reading) return;
    s.setExtra((x) => ({ ...x, boardReads: { ...x.boardReads, [id]: reading } }));
  };
  const readable = (id: string, taskId: string | undefined): taskId is string => {
    if (applicable(taskId) && (s.state().tree.tasks[taskId] !== undefined || goalRead(s.state().tree, taskId)) && diffKey(s.state(), taskId).key !== '') return true;
    clearReading(s, id);
    return false;
  };
  const read = (taskId: string, to: Asked<Reading>): void => {
    let reader = readers.get(taskId);
    if (reader?.folder !== to.folder) {
      const run = diffEffect<Reading>({
        client: o.client, changed: o.changed, asked: () => to,
        state: () => readState(s, taskId, s.state().extra),
        setExtra: (f) => { to.put(f); },
        patch: () => undefined,
      });
      reader = { folder: to.folder, run };
      readers.set(taskId, reader);
      to.onInvalidate?.(() => {
        if (readers.get(taskId)?.folder === to.folder) readers.delete(taskId);
      });
    }
    reader.run();
  };
  const run = (): void => {
    followSelection();
    tabs.sync();
    const current = s.state();
    const frame = s.frame();
    const extra = boardReadsKept(current.extra, frame);
    const places = Object.fromEntries(Object.entries(current.places).map(([folder, place]) => {
      const here = folder === current.attached.folder;
      const cache = boardReadsKept(place.cache, here ? frame : placeFrame(frame, place));
      return [folder, cache === place.cache ? place : { ...place, cache }];
    }));
    if (extra !== current.extra || Object.keys(places).some((folder) => places[folder] !== current.places[folder])) s.set({ extra, places });
    const st = s.state();
    const cockpit = st.ui.cockpit;
    const id = tabOf(cockpit).id;
    // A landing can briefly leave no row before the frame clock catches up. Finish the selected read ahead.
    const taskId = subject(id) ?? wanted()[0];
    // Keep the tab's held answer through a brief gap in board rows, such as a merge landing.
    if (taskId === undefined) return;
    if (!readable(id, taskId)) return;
    if (st.extra.diff?.taskId !== taskId) clearReading(s, id);
    const to = tabs.asked(taskId);
    showReading(id, taskId);
    // Board navigation paints first; a rested row or an explicit tab switch starts the read.
    if (!needsReading(s) || !ready(taskId)) return;
    read(taskId, to);
  };
  return Object.assign(run, { ahead: (taskId: string) => { followSelection(); readAhead = { taskId, seq: s.state().attached_seq }; run(); }, wanted, readers: () => readers.size, counts: tabs.counts });
};

/** The selected board subject, including a pull request's task, independently of the inner tab. */
const boardCheckTask = (s: Session): readonly string[] => {
  const taskId = boardRegionOf(s.frame()).subject?.opens;
  return taskId === undefined || taskId === '' ? [] : [taskId];
};

// E171's "times board keys through their selected detail" needs the initial history read at startup,
// before its board-key call snapshot. Navigation still waits for the worker's 150 ms rest.
const BOOT_AHEAD_MS = 55;

export const boardReadAhead = (s: Session, o: { readonly tabs: (taskId: string) => void; readonly timeline: (taskId: string) => void }): readonly [() => void, () => void, () => void] => {
  const board = (): string | null => boardCheckTask(s)[0] ?? null;
  const boot = (): boolean => !boardHasKeys(s.state()) && s.state().ui.boardAt === null;
  const scope = (): number => s.state().attached_seq;
  return [
    litAhead({ lit: () => board() ?? litTask(s.state()), read: o.timeline, scope }),
    litAhead({ lit: () => boot() ? board() : null, read: o.tabs, delayMs: BOOT_AHEAD_MS, scope }),
    litAhead({ lit: () => boot() ? null : board(), read: o.tabs, scope }),
  ];
};
