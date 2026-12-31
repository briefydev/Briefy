// The composer's own keys on the page: Esc stops the answer under way and the arrows walk the lines typed earlier, as
// `panel-keys.ts` decides. Enter stays with the form. The starting lines write into it too.
import { must } from './page.js';
import { composerKey, historyOf, rowsAround, type Drawn, type Field, type History } from './panel-keys.js';
import type { Lines } from './panel-lines.js';
import type { Stop } from './panel-stop.js';

/** Styles that decide where the field's words wrap, copied onto the element that measures them. */
const WRAPS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak', 'paddingLeft', 'paddingRight'] as const;
/** An element that takes no room and is never read aloud, laid out as the field is: the field's own mirror
 *  (`.field::after`) holds all its words and stops at a third of the window, so it cannot say where the caret's row is. */
const measurer = (): HTMLElement => {
  const m = document.createElement('div');
  m.setAttribute('aria-hidden', 'true');
  Object.assign(m.style, { position: 'fixed', top: '0', left: '0', visibility: 'hidden', pointerEvents: 'none', boxSizing: 'border-box', border: '0', paddingTop: '0', paddingBottom: '0' });
  document.body.append(m);
  return m;
};
const px = (v: string): number => Number.parseFloat(v);
/** The rows of the characters beside the caret, laid out as the field lays them out; believed only where the copy
 *  draws as many rows as the field itself. */
const beside = (area: HTMLTextAreaElement, m: HTMLElement, style: CSSStyleDeclaration, rows: number): Pick<Drawn, 'before' | 'after'> => {
  const line = px(style.lineHeight), caret = area.selectionStart;
  for (const name of WRAPS) m.style[name] = style[name];
  m.style.width = `${String(area.clientWidth)}px`;
  // The space with no width lets a last line that is empty, after a line break, take its row.
  m.textContent = `${area.value}\u200b`;
  const box = m.getBoundingClientRect(), text = m.firstChild;
  if (!(text instanceof Text) || Math.round(box.height / line) !== rows) return { before: null, after: null };
  const rowAt = (i: number): number | null => {
    const range = document.createRange();
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const r = range.getBoundingClientRect(), row = Math.round((r.top - box.top) / line);
    return r.height > 0 && Number.isFinite(row) ? row : null;
  };
  return { before: rowAt(caret - 1), after: rowAt(caret) };
};
/** What the arrows read of the field. The field's own height says how many rows it draws; the copy is laid out only
 *  for a caret inside a line of several rows. Where nothing can be told, the line breaks alone decide. */
const fieldOf = (area: HTMLTextAreaElement, m: () => HTMLElement): Field => {
  const text = area.value, caret = area.selectionStart, style = getComputedStyle(area), line = px(style.lineHeight);
  const rows = Math.round((area.scrollHeight - px(style.paddingTop) - px(style.paddingBottom)) / line);
  if (!area.isConnected || !Number.isFinite(line) || line <= 0) return { text, caret };
  const inside = caret > 0 && caret < text.length && rows > 1;
  return { text, caret, ...rowsAround(caret, text.length, { rows, ...(inside ? beside(area, m(), style, rows) : { before: null, after: null }) }) };
};

type Options = { readonly input: HTMLElement; readonly lines: Pick<Lines, 'typedLines'>; readonly stop: Pick<Stop, 'running' | 'press'>; /** The field's words changed. */ readonly fit: () => void };
/** The keys wired to the field; what comes back is the walk, which a line sent and a new chat end. */
export const installComposer = (o: Options): History => {
  const history = historyOf(() => o.lines.typedLines()), area = o.input instanceof HTMLTextAreaElement ? o.input : null;
  let m: HTMLElement | null = null;
  const composer = {
    field: () => (area === null ? null : fieldOf(area, () => (m ??= measurer()))),
    put: (text: string) => { if (area !== null) area.value = text; o.fit(); },
    esc: () => ({ running: o.stop.running(), listOpen: !must('models').hidden, askOpen: !must('clear-ask').hidden }),
    stop: o.stop.press,
    history,
  };
  o.input.addEventListener('input', history.reset);
  o.input.addEventListener('keydown', (e) => { if (composerKey(composer, e)) e.preventDefault(); });
  // A starting line goes under what is written there already, and is sent by nobody but the user. It is about the page
  // beside the panel, so pressing it names that page.
  for (const start of document.querySelectorAll<HTMLElement>('[data-start]')) {
    start.addEventListener('click', () => {
      if (area === null) return;
      area.value = [area.value.trim(), start.dataset['start'] ?? ''].filter((l) => l !== '').join('\n');
      o.fit();
      area.focus();
      void chrome.runtime.sendMessage({ type: 'this-tab', pageOnly: true });
    });
  }
  return history;
};
