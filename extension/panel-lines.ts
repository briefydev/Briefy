// The panel's scrollback (T10): the lines as drawn, and the same lines kept in the session's storage so a panel
// closed and opened again, or a daemon that went away and came back, shows what was said. A line is one of
// three voices — what you typed, what the front replied (open while it streams), what the daemon said (a task
// done, a card) — and a card is a line with the answers under it as buttons, until one is taken anywhere. The
// buttons speak through `onAnswer`, to the socket the panel holds. A reply is drawn from its Markdown (`reply.ts`);
// its turn's steps stand over it (`panel-steps.ts`); every other line is its text.
import { answerLabel } from '../src/core/card-words.js';
import { glyph, isRecord, made, must, TICK } from './page.js';
import { picturesOf, type Shown } from './panel-pictures.js';
import { stepsBox, type Step, type Steps } from './panel-steps.js';
import { replyIn, type Reply } from './reply.js';

export type Line = { readonly who: 'you' | 'briefy' | 'daemon'; text: string; turnId?: string; open?: boolean; /** The line sent whose turn has not begun, and its name; `behind`: another is before it; `asks`: a card holds it up. */ sent?: { readonly ref: string; readonly input: string; readonly pictured?: true }; /** The pictures that went with a line the user sent, as small copies. */ readonly pictures?: readonly Shown[]; behind?: boolean; asks?: true; /** Who answers it, and since when it is waited for. */ by?: string; since?: number; /** Not taken: its words say why, and are no answer. */ unsent?: true; /** Its turn's place in the conversation. */ seq?: number; readonly questionId?: string; readonly options?: readonly string[]; /** Its options are ticked, and sent together. */ readonly several?: true; ticked?: readonly string[]; taken?: string; /** Taken down with nobody's answer. */ closed?: true; steps?: Step[]; /** What an open reply's turn is at between its steps. */ now?: string };

/** How much a session keeps: a day's chat, not a log. */
const SCROLLBACK_LINES = 400;
const KEEP = 'scrollback';
const KEEP_DEBOUNCE_MS = 100;
/** Whose words a line is, for a reader that does not see its side or its colour. */
const VOICE = { you: 'You', briefy: 'Briefy', daemon: 'News from Briefy' } as const;

const isLine = (v: unknown): v is Line => isRecord(v) && (v['who'] === 'you' || v['who'] === 'briefy' || v['who'] === 'daemon') && typeof v['text'] === 'string';

type Said = { /** A card's button pressed, or its ticked options sent. */ readonly onAnswer: (questionId: string, answer: string, picked?: readonly string[]) => void; /** A line let go at the limit. */ readonly onGone: (line: Line) => void };

export type Lines = {
  /** At the end, or over the reply `before`. */
  readonly push: (line: Line, before?: Line) => void;
  /** The card that asked this question, taken or not. */
  readonly card: (questionId: string) => Line | null;
  /** The reply whose steps hold a call. */
  readonly holding: (callId: string) => Line | null;
  readonly redraw: (line: Line) => void;
  /** Every reply still open is closed, but for those whose turn has not begun. */
  readonly closeAll: () => void;
  /** What the session kept, drawn again; gives the lines. */
  readonly restore: () => Promise<readonly Line[]>;
  /** The chat began anew: every line goes but a card that still waits for its answer and a line sent whose turn has not
   *  begun, which is the new chat's. Gives those that went. */
  readonly letGo: () => readonly Line[];
  /** The place of the newest turn drawn, 0 with none. */
  readonly newest: () => number;
  /** The lines the user typed in this chat, oldest first. */
  readonly typedLines: () => readonly string[];
};

/** A line's place on the page; a reply is drawn on from where it was, and `copy` stands in it once it is whole. */
type Drawn = { readonly node: HTMLElement; readonly reply?: Reply; readonly copy?: HTMLElement; readonly steps?: Steps };

const COPY_GLYPH = 'M9 9h10v10H9zM5 15V5h10';
/** Copies the answer's own Markdown; where the browser keeps the clipboard shut, the answer is selected instead. */
const copyOf = (node: HTMLElement, text: () => string): HTMLElement => {
  const b = made('button', 'copy'), draw = (name: string, d: string): void => {
    b.title = name;
    b.ariaLabel = name;
    b.replaceChildren(glyph(d));
  };
  const offer = (): void => { draw('Copy the answer', COPY_GLYPH); };
  b.type = 'button';
  offer();
  b.addEventListener('blur', offer);
  b.addEventListener('click', () => {
    navigator.clipboard.writeText(text()).then(
      () => {
        draw('Copied', TICK);
        must('heard').textContent = 'Copied';
      },
      () => { getSelection()?.selectAllChildren(node); },
    );
  });
  return b;
};

const newlyDrawn = (line: Line): Drawn => {
  const node = made('div');
  node.role = 'group';
  node.ariaLabel = line.questionId === undefined ? VOICE[line.who] : 'Briefy asks';
  return line.who === 'briefy' ? { node, reply: replyIn(node), copy: copyOf(node, () => line.text), steps: stepsBox() } : { node };
};

const courseOf = (line: Line): Parameters<Steps['draw']>[0] => ({ steps: line.steps ?? [], now: line.now ?? '', open: line.open === true, worded: line.text !== '', sent: line.sent !== undefined, behind: line.behind === true, asks: line.asks === true, by: line.by, since: line.since });

export const installLines = ({ onAnswer, onGone }: Said): Lines => {
  const main = must('lines');
  const heard = must('heard');
  const lines: Line[] = [];
  const nodes = new Map<Line, Drawn>();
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
  /** Said to a screen reader once a line is whole: a reply is announced as it begins and read as it ends. */
  const announce = (line: Line, node: HTMLElement): void => {
    if (line.who === 'you') return;
    if (line.open === true) heard.textContent = 'Briefy is replying';
    // A card's buttons run together in its node's text.
    else heard.textContent = [line.questionId === undefined ? node.textContent : line.text, ...(line.options ?? []).map(answerLabel)].join('\n');
  };
  const answers = (line: Line): HTMLElement => {
    const box = made('div', 'answers');
    for (const option of line.options ?? []) {
      const b = made('button', '', answerLabel(option));
      b.type = 'button';
      b.addEventListener('click', () => {
        if (line.questionId !== undefined) onAnswer(line.questionId, option);
      });
      box.append(b);
    }
    return box;
  };
  /** The options of a card that takes several, ticked in place so the focus stays, and the button that sends them. */
  const ticks = (line: Line): HTMLElement => {
    const box = made('div', 'answers'), send = made('button', 'primary', 'Send the ticked answers');
    const picked = (): readonly string[] => (line.options ?? []).filter((o) => line.ticked?.includes(o) === true);
    send.type = 'button';
    send.disabled = picked().length === 0;
    send.addEventListener('click', () => {
      if (line.questionId !== undefined) onAnswer(line.questionId, picked().join(', '), picked());
    });
    for (const option of line.options ?? []) {
      const b = made('button'), show = (): void => {
        const on = picked().includes(option);
        b.textContent = `${on ? '☑' : '☐'} ${answerLabel(option)}`;
        b.ariaPressed = String(on);
      };
      b.type = 'button';
      b.addEventListener('click', () => {
        line.ticked = picked().includes(option) ? picked().filter((o) => o !== option) : [...picked(), option];
        show();
        send.disabled = picked().length === 0;
        keep(line);
      });
      show();
      box.append(b);
    }
    box.append(send);
    return box;
  };
  /** A card's question over what its answers cost, then the answers, all alike: the daemon names none as the main one. Once
   *  answered it is one line, which opens the question. */
  const cardIn = (line: Line): readonly HTMLElement[] => {
    const [asked = '', ...more] = line.text.split('\n');
    const said = [made('div', 'asked', asked), ...(more.length === 0 ? [] : [made('div', 'more', more.join('\n'))])];
    if (line.taken !== undefined) {
      const fold = made('details');
      fold.append(made('summary', 'took', line.closed === true ? 'Closed without an answer' : `You chose: ${answerLabel(line.taken)}`), ...said);
      return [fold];
    }
    return [
      ...said,
      line.several === true ? ticks(line) : answers(line),
    ];
  };
  /** The reply's own children are what it drew: the button stands aside while it draws. */
  const drawReply = (line: Line, { node, reply, copy }: Drawn): void => {
    copy?.remove();
    reply?.draw(line.text, { open: line.open === true });
    if (copy !== undefined && line.open !== true && line.unsent !== true && line.text.trim() !== '') node.append(copy);
  };
  const draw = (line: Line, drawn: Drawn): void => {
    const { node, reply, steps } = drawn;
    const isCard = line.questionId !== undefined;
    node.className = `line ${line.who}${line.open === true ? ' open' : ''}${isCard ? ' card' : ''}${line.taken === undefined ? '' : ' taken'}`;
    if (reply !== undefined) drawReply(line, drawn);
    else if (isCard) node.replaceChildren(...cardIn(line));
    else node.replaceChildren(...picturesOf(line.pictures), line.text);
    steps?.draw(courseOf(line));
  };
  const atBottom = (): boolean => main.scrollHeight - main.scrollTop - main.clientHeight < main.clientHeight;
  const drop = (gone: Line): void => {
    nodes.get(gone)?.node.remove();
    nodes.get(gone)?.steps?.box.remove();
    nodes.delete(gone);
    onGone(gone);
  };
  const letGo = (): readonly Line[] => {
    const stays = new Set(lines.filter((l) => l.questionId !== undefined && l.taken === undefined));
    // Its own line is the nearest one above it: a card can stand between the two.
    for (const [at, l] of lines.entries()) {
      if (l.sent === undefined || l.open !== true || l.turnId !== undefined) continue;
      const typed = lines.slice(0, at).findLast((one) => one.who === 'you');
      stays.add(l);
      if (typed !== undefined) stays.add(typed);
    }
    const gone = lines.filter((l) => !stays.has(l));
    for (const l of gone) drop(l);
    lines.splice(0, lines.length, ...lines.filter((l) => stays.has(l)));
    document.body.classList.toggle('said', lines.length > 0);
    heard.textContent = 'New chat';
    keepNow();
    return gone;
  };
  /** Puts a line in its place among the lines and on the page. */
  const put = (line: Line, drawn: Drawn, before: Line | undefined): void => {
    const at = before === undefined ? -1 : lines.indexOf(before), under = before === undefined ? undefined : nodes.get(before);
    lines.splice(at < 0 ? lines.length : at, 0, line);
    main.insertBefore(drawn.node, under?.steps?.box ?? under?.node ?? null);
    if (drawn.steps !== undefined) main.insertBefore(drawn.steps.box, drawn.node);
  };
  const add = (line: Line, before?: Line): HTMLElement => {
    const follow = atBottom();
    const drawn = newlyDrawn(line);
    nodes.set(line, drawn);
    draw(line, drawn);
    put(line, drawn, before);
    document.body.classList.add('said');
    while (lines.length > SCROLLBACK_LINES) {
      const gone = lines.shift();
      if (gone !== undefined) drop(gone);
    }
    if (follow) main.scrollTop = main.scrollHeight;
    keep(line);
    return drawn.node;
  };
  const redraw = (line: Line): void => {
    const drawn = nodes.get(line);
    if (drawn !== undefined) {
      draw(line, drawn);
      if (line.open === false) announce(line, drawn.node);
    }
    if (atBottom()) main.scrollTop = main.scrollHeight;
    keep(line);
  };
  const restore = async (): Promise<readonly Line[]> => {
    const got: unknown = await chrome.storage.session.get(KEEP);
    const kept = isRecord(got) ? got[KEEP] : null;
    for (const line of Array.isArray(kept) ? kept.filter(isLine) : []) add({ ...line, open: false });
    return [...lines];
  };
  return {
    push: (line, before) => { announce(line, add(line, before)); },
    card: (questionId) => lines.findLast((l) => l.questionId === questionId) ?? null,
    holding: (callId) => lines.findLast((l) => l.steps?.some((s) => s.callId === callId) === true) ?? null,
    redraw,
    closeAll: () => {
      for (const l of lines.filter((one) => one.open === true && one.sent === undefined)) {
        l.open = false;
        redraw(l);
      }
    },
    restore,
    letGo,
    newest: () => Math.max(0, ...lines.map((l) => l.seq ?? 0)),
    typedLines: () => lines.flatMap((l) => (l.who === 'you' ? [l.text] : [])),
  };
};
