// The panel's scrollback (T10): the lines as drawn, and the same lines kept in the session's storage so a panel
// closed and opened again, or a daemon that went away and came back, shows what was said. A line is one of
// three voices — what you typed, what the front replied (open while it streams), what the daemon said (a task
// done, a card) — and a card is a line with the answers under it as buttons, until one is taken anywhere. The
// buttons are the only thing here that speaks: through `onAnswer`, to the socket the panel holds.
import type { PanelRow } from '../src/browser/protocol.js';

export type Line = { readonly who: 'you' | 'briefy' | 'daemon'; text: string; readonly turnId?: string; open?: boolean; readonly questionId?: string; readonly options?: readonly string[]; taken?: string };

/** How much a session keeps: a day's chat, not a log. */
const SCROLLBACK_LINES = 400;
const KEEP = 'scrollback';
const KEEP_DEBOUNCE_MS = 100;

const must = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`panel.html has no #${id}`);
  return el;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isLine = (v: unknown): v is Line => isRecord(v) && (v['who'] === 'you' || v['who'] === 'briefy' || v['who'] === 'daemon') && typeof v['text'] === 'string';

export type Lines = {
  readonly push: (line: Line) => void;
  /** The open reply of a turn, to append to; null once it is done or was never begun. */
  readonly openReply: (turnId: string) => Line | null;
  /** The card that asked this question, taken or not. */
  readonly card: (questionId: string) => Line | null;
  readonly redraw: (line: Line) => void;
  /** Every reply still open is closed — a daemon that restarted will not finish it. */
  readonly closeAll: () => void;
  readonly rows: (rows: readonly PanelRow[]) => void;
  /** What the session kept, drawn again. */
  readonly restore: () => Promise<void>;
};

export const installLines = (onAnswer: (questionId: string, answer: string) => void): Lines => {
  const main = must('lines');
  const board = must('rows');
  const lines: Line[] = [];
  const nodes = new Map<Line, HTMLElement>();
  let keeping: ReturnType<typeof setTimeout> | null = null;

  /** Kept at once for a line that is whole — a page closing inside a debounce would lose it — and inside a
   *  debounce only for a reply still streaming, where every token is a redraw. */
  const keepNow = (): void => {
    if (keeping !== null) clearTimeout(keeping);
    keeping = null;
    void chrome.storage.session.set({ [KEEP]: lines.slice(-SCROLLBACK_LINES) });
  };
  const keep = (line: Line): void => {
    if (line.open === true) keeping ??= setTimeout(keepNow, KEEP_DEBOUNCE_MS);
    else keepNow();
  };
  const answers = (line: Line): HTMLElement => {
    const box = document.createElement('div');
    box.className = 'answers';
    for (const option of line.options ?? []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = option;
      b.disabled = line.taken !== undefined;
      b.addEventListener('click', () => {
        if (line.questionId !== undefined) onAnswer(line.questionId, option);
      });
      box.append(b);
    }
    return box;
  };
  const draw = (line: Line, node: HTMLElement): void => {
    const isCard = line.questionId !== undefined;
    node.className = `line ${line.who}${line.open === true ? ' open' : ''}${isCard ? ' card' : ''}${line.taken === undefined ? '' : ' taken'}`;
    node.replaceChildren(document.createTextNode(line.text));
    if (!isCard) return;
    node.append(answers(line));
    if (line.taken !== undefined) {
      const took = document.createElement('div');
      took.className = 'taken';
      took.textContent = `→ ${line.taken}`;
      node.append(took);
    }
  };
  const atBottom = (): boolean => main.scrollHeight - main.scrollTop - main.clientHeight < main.clientHeight;
  const push = (line: Line): void => {
    const follow = atBottom();
    lines.push(line);
    const node = document.createElement('div');
    nodes.set(line, node);
    draw(line, node);
    main.append(node);
    while (lines.length > SCROLLBACK_LINES) {
      const gone = lines.shift();
      if (gone !== undefined) {
        nodes.get(gone)?.remove();
        nodes.delete(gone);
      }
    }
    if (follow) main.scrollTop = main.scrollHeight;
    keep(line);
  };
  const redraw = (line: Line): void => {
    const node = nodes.get(line);
    if (node !== undefined) draw(line, node);
    if (atBottom()) main.scrollTop = main.scrollHeight;
    keep(line);
  };
  const rows = (list: readonly PanelRow[]): void => {
    board.replaceChildren(
      ...list.map((r) => {
        const row = document.createElement('div');
        row.className = 'row';
        for (const [cls, text] of [['id', `#${r.id}`], ['state', r.state], ['brief', r.brief]] as const) {
          const cell = document.createElement('span');
          cell.className = cls;
          cell.textContent = text;
          row.append(cell);
        }
        return row;
      }),
    );
  };
  const restore = async (): Promise<void> => {
    const got: unknown = await chrome.storage.session.get(KEEP);
    const kept = isRecord(got) ? got[KEEP] : null;
    for (const line of Array.isArray(kept) ? kept.filter(isLine) : []) push({ ...line, open: false });
  };
  return {
    push,
    openReply: (turnId) => lines.findLast((l) => l.who === 'briefy' && l.turnId === turnId && l.open === true) ?? null,
    card: (questionId) => lines.findLast((l) => l.questionId === questionId) ?? null,
    redraw,
    closeAll: () => {
      for (const l of lines) {
        if (l.open === true) {
          l.open = false;
          redraw(l);
        }
      }
    },
    rows,
    restore,
  };
};
