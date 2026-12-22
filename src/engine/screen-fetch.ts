// The attached worker's terminal, fetched as what changed (rooms P1a, task row 1). The client names the revision
// it holds and the daemon answers with the rows that differ; the rows it already has keep their identity, so
// the pane re-inks only what changed (`vendor-ink.ts`). One fetch per pane is in flight at a time and a tick that
// lands meanwhile asks once more when it returns — the newest screen wins, and no answer is merged onto a
// revision it was not asked from.
import type { Client } from '../ui/client.js';
import { frameResult, screenResult, type FrameSince, type FrameView, type ScreenView } from '../core/rpc.js';
import type { Extra } from '../ui/live.js';
import { paneCopy } from './select.js';
import type { Session } from './session.js';

type Held = ScreenView & { readonly at: NonNullable<ScreenView['at']> };

/** The copy a frame was asked from is the copy it is put on: the same terminal, at the same revision. */
const fits = (had: ScreenView | undefined, from: FrameSince | null): had is Held => had?.at !== undefined && from?.screen === had.at.screen && from.rev === had.at.rev;

/** The client's scrollback with a frame's put on it: its tail added and its start cut to what the terminal keeps
 *  — all of it replaced, when the frame sent all it keeps; left as it was, when the frame held it back. */
const scrolledOf = (had: Held, f: FrameView): ScreenView['rows'] => (f.kept === 0 ? [] : [...had.rows.slice(0, had.at.kept), ...f.history].slice(-f.kept));

/** The client's rows with a frame put on them: the grid rows it names replaced, the scrollback as above. Null when
 *  the frame is not of these rows — another terminal, or a revision this copy is not at — and the whole screen
 *  must be asked for. */
export const mergeFrame = (had: ScreenView | undefined, f: FrameView, from: FrameSince | null): ScreenView | null => {
  // A picture's PNG comes once; after that the frame places it and the copy held is drawn.
  const pictures = f.pictures.map((p) => (p.png !== undefined || p.held !== undefined ? p : { ...p, ...pngIn(had, p.id) }));
  const head = { size: f.size, cursor: f.cursor, last: f.last, retired: f.retired, title: f.title, mouse: f.mouse, keys: f.keys, pictures };
  const at = { screen: f.screen, rev: f.rev };
  if (f.whole) return { ...head, rows: [...f.history, ...f.rows.map(([, row]) => row)], clip: f.clip ?? null, at: { ...at, kept: f.history.length } };
  if (!fits(had, from)) return null;
  const grid = had.rows.slice(had.at.kept);
  for (const [i, row] of f.rows) grid[i] = row;
  const scrolled = scrolledOf(had, f);
  // A copy absent from the frame is the one held: it is sent once per new copy.
  return { ...head, rows: [...scrolled, ...grid], clip: f.clip === undefined ? had.clip : f.clip, at: { ...at, kept: scrolled.length } };
};

const pngIn = (had: ScreenView | undefined, id: number): { readonly png?: string } => {
  const png = had?.pictures.find((p) => p.id === id)?.png;
  return png === undefined ? {} : { png };
};

/** What the client holds of a pane's terminal, as the question the next frame answers. */
const sinceOf = (had: ScreenView | undefined): FrameSince | null => (had?.at === undefined ? null : { screen: had.at.screen, rev: had.at.rev, retired: had.retired, clip: had.clip?.seq ?? 0 });

/** A daemon older than frames says so, and the whole screen is fetched from it as before. */
const UNKNOWN = 'unknown method';
/** How long after a flooding frame the scrollback is asked for again. */
const CALM_MS = 100;

export type ScreenFetch = (taskId: string) => void;

export const screenFetch = (s: { readonly extra: () => Extra; readonly setExtra: Session['setExtra'] }, o: { readonly client: Pick<Client, 'call'>; /** Whether the pane still wants this task's screen: a late answer for one that has gone is dropped. */ readonly wanted: (taskId: string) => boolean; readonly changed: () => void; /** A copy the program asked for (`select.ts paneCopy`): passed on to your terminal if this pane has your keys (`typing`), and said in one line either way. */ readonly copy: (text: string) => void; readonly say: (line: string) => void; readonly typing: (taskId: string) => boolean }): ScreenFetch => {
  const flying = new Set<string>();
  const again = new Set<string>();
  /** A pane whose scrollback the daemon held back while its terminal flooded is asked again once it may have
   *  calmed: a flood that ends draws nothing more, so no tick would ever ask for it. */
  const calming = new Map<string, ReturnType<typeof setTimeout>>();
  let whole = false;

  const land = (taskId: string, next: ScreenView): void => {
    const had = s.extra().screens[taskId];
    // The copy that was there when the pane opened is not made again: only a copy newer than the one held.
    if (had !== undefined && next.clip !== null && next.clip.seq !== had.clip?.seq) {
      const asked = paneCopy(next.clip, { taskId, typing: o.typing(taskId) });
      if (asked.text !== null) o.copy(asked.text);
      o.say(asked.note);
    }
    s.setExtra((x) => ({ ...x, screens: { ...x.screens, [taskId]: next } }));
    o.changed();
  };

  const settled = (taskId: string): void => {
    flying.delete(taskId);
    if (again.delete(taskId)) ask(taskId);
  };

  /** The whole screen, from a daemon that has no frames. */
  const legacy = (taskId: string): void => {
    void o.client.call('task.screen', { taskId }).then((r) => {
      const shaped = screenResult.safeParse(r.ok ? r.value : null);
      if (shaped.success && o.wanted(taskId)) land(taskId, shaped.data);
      settled(taskId);
    });
  };

  const ask = (taskId: string): void => {
    if (flying.has(taskId)) {
      again.add(taskId);
      return;
    }
    flying.add(taskId);
    if (whole) {
      legacy(taskId);
      return;
    }
    const since = sinceOf(s.extra().screens[taskId]);
    void o.client.call('task.frame', { taskId, since }).then((r) => {
      const shaped = frameResult.safeParse(r.ok ? r.value : null);
      // An error that is not a refusal about this task, or an answer that is not a frame, is a daemon that has no
      // frames: it is asked for whole screens from here on.
      if (r.ok ? !shaped.success : r.error.startsWith(UNKNOWN)) {
        whole = true;
        legacy(taskId);
        return;
      }
      if (shaped.success && o.wanted(taskId)) framed(taskId, shaped.data, since);
      settled(taskId);
    });
  };

  /** A frame put on the pane's copy; a pane whose copy it does not fit is cleared and asked for whole. */
  const framed = (taskId: string, f: FrameView, since: FrameSince | null): void => {
    const next = mergeFrame(s.extra().screens[taskId], f, since);
    if (next === null) {
      s.setExtra((x) => ({ ...x, screens: Object.fromEntries(Object.entries(x.screens).filter(([id]) => id !== taskId)) }));
      again.add(taskId);
      return;
    }
    land(taskId, next);
    if (f.behind && !calming.has(taskId)) calming.set(taskId, setTimeout(() => {
      calming.delete(taskId);
      ask(taskId);
    }, CALM_MS));
  };
  return ask;
};
