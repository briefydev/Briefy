// The browser's own hands, made (2026-09-24): each hand step (`hand-steps.ts`) as the debugger commands a person's
// hands would be — `Input.dispatchMouseEvent` along a path with the button held, `Input.dispatchKeyEvent`, the
// wheel, `Input.dispatchDragEvent` carrying files, the file picker intercepted and given its files by the node it
// opened for (`DOM.setFileInputFiles` by `backendNodeId`: the one way an extension's debugger may set a file —
// crbug 928255 refuses it by selector), a paste event carrying text or files, and code run in the page. Made once,
// on one `debug` call that either backend answers (`protocol.ts` `cdp`), so the extension and the own Chrome hold
// no copy. Every event is the browser's own, `isTrusted` and all. Points are resolved already: viewport CSS pixels.
import { GOAL } from '../core/budgets.js';
import { fitted } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';

type Params = Record<string, unknown>;
export type At = { readonly x: number; readonly y: number };
/** One debugger command on the tab, and the event waited for with it. */
export type Debug = (method: string, params?: Params, wait?: { readonly event: string; readonly ms: number }) => Promise<Result<{ readonly result: Params; readonly event: Params | null }, string>>;
/** A file read off disk for a paste: its name, its type, its bytes. */
export type FileData = { readonly name: string; readonly type: string; readonly base64: string };

const isRecord = (v: unknown): v is Params => typeof v === 'object' && v !== null;
/** A drag moves in steps this far apart at most, as a hand does: a page that follows the pointer sees it travel. */
const STEP_PX = 12;
const MAX_MOVES = 40;
/** How long a press is given to open a file picker: the picker opens on the release, in a frame or two. */
const PICKER_MS = 4000;
/** How long a drag is given to be taken up as the page's own (HTML draggable) before it is pointer moves alone. */
const DRAG_MS = 400;
const DRAG_BEGUN = 'Input.dragIntercepted';
/** A drag begun after that time: none of its path reached the page, and it was ended with nothing dropped. */
const DRAG_LATE = 'the browser began the drag too late, so it was cancelled and nothing was dropped';
/** No drag of the browser's own: whether the page took the pointer's path as one is only on its screen. */
const DRAG_NONE = 'the browser began no drag of its own there: the pointer was carried along with the button held and let go, which moves something only where the page follows the pointer';
const BUTTONS: Readonly<Record<string, number>> = { left: 1, right: 2, middle: 4 };

const mouse = (debug: Debug, type: string, at: At, o: { readonly button: string; readonly held: boolean; readonly count?: number; readonly wait?: Parameters<Debug>[2] }): ReturnType<Debug> =>
  debug('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: type === 'mouseMoved' && !o.held ? 'none' : o.button, buttons: o.held ? (BUTTONS[o.button] ?? 1) : 0, clickCount: o.count ?? (type === 'mouseMoved' ? 0 : 1) }, o.wait);

/** The points between two, `STEP_PX` apart: the path a hand takes. */
const between = (a: At, b: At): readonly At[] => {
  const n = Math.min(MAX_MOVES, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_PX)));
  return Array.from({ length: n }, (_, i) => ({ x: a.x + ((b.x - a.x) * (i + 1)) / n, y: a.y + ((b.y - a.y) * (i + 1)) / n }));
};
const along = (path: readonly At[]): readonly At[] => path.slice(1).flatMap((p, i) => between(path[i] ?? p, p));

/** Whether what is under a point is the page's own draggable — an HTML `draggable`, a link, an image — which a
 *  pointer moved alone never drags: the browser's drag must be taken up and dropped (`Input.setInterceptDrags`). */
const draggableAt = async (debug: Debug, at: At): Promise<boolean> => {
  const got = await debug('Runtime.evaluate', { expression: `!!document.elementFromPoint(${String(at.x)}, ${String(at.y)})?.closest('[draggable="true"], a[href], img')`, returnByValue: true });
  return got.ok && isRecord(got.value.result['result']) && got.value.result['result']['value'] === true;
};

/** The browser's own drag — its interception on since before the press, which is where Chrome starts one — taken
 *  up on the first move and dropped at the end of the path. */
const nativeDrag = async (debug: Debug, path: readonly At[], button: string): Promise<Result<boolean, string>> => {
  const moves = along(path);
  const first = moves[0];
  if (first === undefined) return ok(false);
  const taken = await debug('Input.dispatchMouseEvent', { type: 'mouseMoved', x: first.x, y: first.y, button, buttons: BUTTONS[button] ?? 1 }, { event: DRAG_BEGUN, ms: DRAG_MS });
  const data = taken.ok ? taken.value.event?.['data'] : undefined;
  // Not taken up in time: the interception stays on, so a drag the browser begins late is never a real one.
  if (data === undefined) return ok(false);
  await debug('Input.dispatchDragEvent', { type: 'dragEnter', x: first.x, y: first.y, data });
  for (const p of moves) await debug('Input.dispatchDragEvent', { type: 'dragOver', x: p.x, y: p.y, data });
  const end = path.at(-1) ?? first;
  await debug('Input.dispatchDragEvent', { type: 'drop', x: end.x, y: end.y, data });
  await mouse(debug, 'mouseReleased', end, { button, held: false });
  await debug('Input.setInterceptDrags', { enabled: false });
  return ok(true);
};

/** The pointer carried along the path with the button held, and let go at its end: where that was, and whether the
 *  browser began a drag of its own on the way, which keeps the path from the page. */
const carried = async (debug: Debug, start: At, path: readonly At[], button: string): Promise<{ readonly end: At; readonly dragged: boolean }> => {
  const end = path.at(-1) ?? start, wait = { event: DRAG_BEGUN, ms: 0 };
  const sent: Awaited<ReturnType<Debug>>[] = [];
  for (const p of along(path)) sent.push(await mouse(debug, 'mouseMoved', p, { button, held: true, wait }));
  sent.push(await mouse(debug, 'mouseReleased', end, { button, held: false, wait }));
  return { end, dragged: sent.some((x) => x.ok && x.value.event !== null) };
};

/** A drag the browser began too late to be taken up, ended where the pointer was let go, and the interception with
 *  it: one left open keeps every later press, click and wheel from the page. */
const ended = async (debug: Debug, at: At): Promise<void> => {
  await debug('Input.dispatchDragEvent', { type: 'dragCancel', x: at.x, y: at.y, data: { items: [], dragOperationsMask: 0 } });
  await debug('Input.setInterceptDrags', { enabled: false });
};

/** A real click at one point, `count` times over: a double-click at two, as the browser counts them. */
const clicks = async (debug: Debug, at: At, o: { readonly button: string; readonly count: number }): Promise<Result<string, string>> => {
  for (let n = 1; n <= o.count; n += 1) {
    await mouse(debug, 'mousePressed', at, { button: o.button, held: true, count: n });
    await mouse(debug, 'mouseReleased', at, { button: o.button, held: false, count: n });
  }
  return ok('');
};

/** The pointer pressed at the first point, carried along the rest with the button held, let go at the last. One
 *  point is a click — `count` of them, a double-click at two. A drag that did not take is said, never a success. */
export const pointerAct = async (debug: Debug, path: readonly At[], o: { readonly button: string; readonly count: number }): Promise<Result<string, string>> => {
  const start = path[0];
  if (start === undefined) return err('a pointer step needs a point');
  const moved = await mouse(debug, 'mouseMoved', start, { button: o.button, held: false });
  if (!moved.ok) return moved;
  if (path.length === 1) return clicks(debug, start, o);
  const native = await draggableAt(debug, start);
  if (native) await debug('Input.setInterceptDrags', { enabled: true });
  await mouse(debug, 'mousePressed', start, { button: o.button, held: true });
  if (native) {
    const dragged = await nativeDrag(debug, path, o.button);
    if (dragged.ok && dragged.value) return ok('');
  }
  const { end, dragged } = await carried(debug, start, path, o.button);
  if (!native) return ok('');
  await ended(debug, end);
  return dragged ? err(DRAG_LATE) : ok(DRAG_NONE);
};

/** Files into the picker a press at the point opens: the picker intercepted, never shown, and given the files by
 *  the input it opened for. A press that opens none is said — the planner names the control that does. */
export const uploadAct = async (debug: Debug, at: At, files: readonly string[]): Promise<Result<string, string>> => {
  const on = await debug('Page.setInterceptFileChooserDialog', { enabled: true });
  if (!on.ok) return on;
  try {
    await mouse(debug, 'mouseMoved', at, { button: 'left', held: false });
    await mouse(debug, 'mousePressed', at, { button: 'left', held: true });
    const released = await debug('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 }, { event: 'Page.fileChooserOpened', ms: PICKER_MS });
    if (!released.ok) return released;
    const opened = released.value.event;
    const node = opened?.['backendNodeId'];
    if (opened === null || typeof node !== 'number') return err('no file picker opened there — upload on the control that opens one (its Upload, Choose file or Attach button)');
    if (opened['mode'] === 'selectSingle' && files.length > 1) return err(`that picker takes one file, and ${String(files.length)} were given`);
    const set = await debug('DOM.setFileInputFiles', { files: [...files], backendNodeId: node });
    return set.ok ? ok(`the file picker took ${files.map((f) => f.split('/').at(-1) ?? f).join(', ')}`) : set;
  } finally {
    await debug('Page.setInterceptFileChooserDialog', { enabled: false });
  }
};

/** Files dropped on the point, as from the desktop: the browser builds the drop's data from the paths itself. */
export const dropAct = async (debug: Debug, at: At, files: readonly string[]): Promise<Result<string, string>> => {
  const data = { items: [], files: [...files], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    const sent = await debug('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
    if (!sent.ok) return sent;
  }
  return ok(`dropped ${files.map((f) => f.split('/').at(-1) ?? f).join(', ')}`);
};

/** A paste where the focus is: the page's own paste handler given the text or the files first — an editor that
 *  reads the clipboard takes it there — and text the page left alone typed in as a paste would. */
export const pasteAct = async (debug: Debug, o: { readonly text: string; readonly files: readonly FileData[] }): Promise<Result<string, string>> => {
  const expression = `(() => { const dt = new DataTransfer(); const text = ${JSON.stringify(o.text)}; if (text !== '') dt.setData('text/plain', text);
    for (const f of ${JSON.stringify(o.files)}) { const b = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)); dt.items.add(new File([b], f.name, { type: f.type })); }
    const target = document.activeElement ?? document.body; const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
    return target.dispatchEvent(e) ? 'left' : 'taken'; })()`;
  const pasted = await debug('Runtime.evaluate', { expression, returnByValue: true, userGesture: true });
  if (!pasted.ok) return pasted;
  const taken = isRecord(pasted.value.result['result']) && pasted.value.result['result']['value'] === 'taken';
  if (!taken && o.text !== '') {
    const typed = await debug('Input.insertText', { text: o.text });
    if (!typed.ok) return typed;
  }
  return ok(o.files.length === 0 ? '' : `pasted ${o.files.map((f) => f.name).join(', ')}${taken ? '' : ' — the page did not take the paste'}`);
};

/** The wheel over a point. */
export const wheelAct = (debug: Debug, at: At, delta: At): Promise<Result<unknown, string>> => debug('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: delta.x, deltaY: delta.y });

/** How the rest of a long answer is had: only the code can give it. */
const restOf = (next: number): string => `the rest was not read: return it in parts, the next from character ${String(next)}, or return a shorter list`;
/** Code in the page, the body of an async function, with a person's gesture: what it returns, as words, as much as one
 *  part of a page's text. */
export const codeAct = async (debug: Debug, js: string): Promise<Result<string, string>> => {
  const ran = await debug('Runtime.evaluate', { expression: `(async () => {\n${js}\n})()`, awaitPromise: true, returnByValue: true, userGesture: true });
  if (!ran.ok) return ran;
  const thrown = ran.value.result['exceptionDetails'];
  if (isRecord(thrown)) {
    const ex = thrown['exception'];
    return err(`the code threw: ${isRecord(ex) && typeof ex['description'] === 'string' ? ex['description'].split('\n')[0] ?? '' : String(thrown['text'])}`);
  }
  const value = isRecord(ran.value.result['result']) ? ran.value.result['result']['value'] : undefined;
  const said = value === undefined ? 'nothing' : typeof value === 'string' ? value : JSON.stringify(value);
  return ok(`the code returned: ${fitted(said, GOAL.textChars, restOf)}`);
};
