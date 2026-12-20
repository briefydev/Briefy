// Pictures a program draws in its terminal — the kitty graphics protocol, iTerm2's inline images, sixel — which xterm
// keeps none of. Each is read beside it into a PNG (`vt-picture-decode.ts`), anchored to the cell it was drawn at, and
// moved with that row into the scrollback. The program's bytes are never passed on: the pane's painter draws each
// picture again (`ui/images.ts`). What a pane holds is bounded, and a picture let go says so where it was.
import { WORKER } from './budgets.js';
import { attempt } from './result.js';
import { CELL_PX, iterm2, kittyPicture, pairs, sixel, unread, type Box, type Decoded } from './vt-picture-decode.js';

/** A picture as a pane shows it. `at` is its top row, counted from the first row that ever left the screen's top: the
 *  screen's first row is the terminal's `retired()`. `png` is absent where the picture is held but not drawable, and
 *  `held` says why. */
export type PanePicture = { readonly id: number; readonly at: number; readonly col: number; readonly cols: number; readonly rows: number; readonly width: number; readonly height: number; readonly png?: string; readonly held?: string };

/** What the pictures need of their terminal. `move` writes cursor motion through the terminal itself. */
export type PictureHost = {
  readonly cursor: () => { readonly row: number; readonly col: number };
  readonly size: () => { readonly cols: number; readonly rows: number };
  readonly screen: () => Screen;
  readonly move: (bytes: string) => void;
  readonly reply: (bytes: string) => void;
};

export type PaneImages = {
  /** A chunk as the program wrote it: everything but its pictures goes `through` to the terminal, in order. */
  readonly write: (bytes: string, through: (text: string) => void) => void;
  /** A row of `screen` left its top as scrollback row `index`. */
  readonly left: (screen: Screen, index: number) => void;
  /** The screen in use was cleared (`screen`), everything was (`all`), or the alternate screen was left (`alternate`). */
  readonly cleared: (what: 'screen' | 'all' | 'alternate') => void;
  /** The pictures still shown: on the screen in use, or in the scrollback rows still kept. */
  readonly shown: (retired: number, kept: number) => readonly PanePicture[];
};

type Screen = 'normal' | 'alternate';
type Anchor = { readonly screen: Screen; readonly row: number } | { readonly kept: number };
type Held = { readonly id: number; anchor: Anchor; readonly col: number; readonly cols: number; readonly rows: number; readonly width: number; readonly height: number; png: string | null; held: string | undefined; readonly kitty: number | undefined };
type Placing = { readonly kitty?: number | undefined; readonly stay?: boolean; readonly under?: boolean };
type Cells = { readonly cols: number; readonly rows: number };
type Kind = 'kitty' | 'iterm2' | 'sixel';
type Open = { readonly kind: Kind; parts: string[]; size: number; over: boolean };

const ESC = '\u001b';
const ST = `${ESC}\\`;
const BEL = '\u0007';
const MB = 1_048_576;
const KITTY = `${ESC}_G`;
const ITERM = `${ESC}]1337;File=`;
const DCS = `${ESC}P`;
/** A DCS opening is read this far for its `q`: sixel's parameters are a few numbers. */
const DCS_HEAD = 64;
const DCS_PARAMS = /^\u001bP[\d;]*q/u;
const DCS_OPEN = /^\u001bP[\d;]*$/u;

const letGo = (): string => `let go: a pane keeps at most ${String(Math.round(WORKER.paneImageChars / MB))} MB of pictures`;

/** The cells a picture takes: as the program asked, else its pixels over a cell's; never wider than the screen, nor
 *  taller than the pane keeps, as rows past that only scroll blank lines out of it. */
const cellsOf = (d: Decoded, box: Box, room: Cells): Cells => {
  const ratio = d.width > 0 && d.height > 0 ? (d.width * CELL_PX.h) / (d.height * CELL_PX.w) : 1;
  const wide = box.cols ?? (box.rows === undefined ? Math.ceil(d.width / CELL_PX.w) : Math.round(box.rows * ratio));
  const high = box.rows ?? (box.cols === undefined ? Math.ceil(d.height / CELL_PX.h) : Math.round(box.cols / ratio));
  return { cols: Math.max(1, Math.min(room.cols, wide || (d.held?.length ?? 1))), rows: Math.max(1, Math.min(room.rows, high)) };
};

/** A decoder that throws leaves a picture held with the reason, never a pane that stops reading. */
const safely = <T>(decode: () => T, held: (d: Decoded) => T): T => {
  const r = attempt(decode);
  return r.ok ? r.value : held(unread(`a picture Briefy cannot read: ${r.error.message}`));
};

/** The second character of each opening, or none yet: every other escape is passed over at once. */
const INTRODUCERS = new Set(['', KITTY[1], ITERM[1], DCS[1]]);

/** Whether `tail` may be a picture sequence's opening cut short. */
const opening = (tail: string): boolean => KITTY.startsWith(tail) || ITERM.startsWith(tail) || DCS_OPEN.test(tail);

/** Where the next picture sequence starts in `text`, its kind and its opening's length — or where an opening cut by the
 *  chunk's end may start, to be read with the next chunk. */
const startIn = (text: string): { readonly at: number; readonly kind: Kind; readonly length: number } | { readonly cut: number } | null => {
  for (let at = text.indexOf(ESC); at >= 0; at = text.indexOf(ESC, at + 1)) {
    if (!INTRODUCERS.has(text[at + 1] ?? '')) continue;
    const rest = text.slice(at, at + ITERM.length);
    if (rest.startsWith(KITTY)) return { at, kind: 'kitty', length: KITTY.length };
    if (rest.startsWith(ITERM)) return { at, kind: 'iterm2', length: ITERM.length };
    const head = rest.startsWith(DCS) ? DCS_PARAMS.exec(text.slice(at, at + DCS_HEAD)) : null;
    if (head !== null) return { at, kind: 'sixel', length: head[0].length };
    if (text.length - at < DCS_HEAD && opening(text.slice(at))) return { cut: at };
  }
  return null;
};

/** Where the sequence open in `text` ends, and its terminator's length: ST, or BEL for iTerm2's OSC. */
const endIn = (text: string, kind: Kind): { readonly at: number; readonly length: number } | null => {
  const st = text.indexOf(ST);
  const bel = kind === 'iterm2' ? text.indexOf(BEL) : -1;
  if (bel >= 0 && (st < 0 || bel < st)) return { at: bel, length: BEL.length };
  return st >= 0 ? { at: st, length: ST.length } : null;
};

/** The cursor's way past a picture: beside its last row, or under it at its first column for sixel. */
const past = (at: { readonly col: number }, cells: Cells, o: Placing, cols: number): string => {
  const under = o.under === true;
  const column = under ? at.col + 1 : Math.min(cols, at.col + cells.cols + 1);
  return `${'\n'.repeat(cells.rows - (under ? 0 : 1))}${ESC}[${String(column)}G`;
};

type Keys = ReadonlyMap<string, string>;

/** A kitty command's keys and its payload. */
const kittyParts = (body: string): { readonly keys: Keys; readonly data: string } => {
  const semi = body.indexOf(';');
  return semi < 0 ? { keys: pairs(body, ','), data: '' } : { keys: pairs(body.slice(0, semi), ','), data: body.slice(semi + 1) };
};

/** The answer a kitty command asks for: where it names an id and `q` does not quiet it. A query is answered alone. */
const kittyAnswer = (keys: Keys, picture: Decoded): string | null => {
  const id = keys.get('i') ?? '0';
  if (id === '0' || (keys.get('q') ?? '0') !== '0') return null;
  return `${KITTY}i=${id};${picture.held === undefined ? 'OK' : 'EINVAL:unreadable'}${ST}`;
};

const kittyPlacing = (keys: Keys): Placing => {
  const id = Number(keys.get('i') ?? 0);
  return { kitty: id > 0 ? id : undefined, stay: keys.get('C') === '1' };
};

const kittyBox = (keys: Keys): Box => ({ ...(keys.has('c') ? { cols: Number(keys.get('c')) } : {}), ...(keys.has('r') ? { rows: Number(keys.get('r')) } : {}) });

export const paneImages = (host: PictureHost): PaneImages => {
  const held: Held[] = [];
  const stored = new Map<number, Decoded>();
  const tops: Record<Screen, number> = { normal: 0, alternate: 0 };
  let next = 1;
  let open: Open | null = null;
  let pending = '';
  let chunks: (Open & { readonly keys: Keys }) | null = null;

  const chars = (): number => held.reduce((n, p) => n + (p.png?.length ?? 0), 0) + [...stored.values()].reduce((n, d) => n + (d.png?.length ?? 0), 0);
  /** Past the bound the oldest go first: a picture sent and never placed, then a drawn one, which keeps its place. */
  const bound = (): void => {
    for (const id of stored.keys()) if (chars() > WORKER.paneImageChars) stored.delete(id);
    for (const p of held.filter((h) => h.png !== null)) {
      if (chars() <= WORKER.paneImageChars) return;
      p.png = null;
      p.held = letGo();
    }
  };
  /** A picture at the cursor, and the cursor moved past it. */
  const place = (d: Decoded, box: Box, o: Placing = {}): void => {
    const at = host.cursor();
    const screen = host.screen();
    const cells = cellsOf(d, box, { cols: host.size().cols - at.col, rows: host.size().rows + WORKER.scrollbackRows });
    held.push({ id: next++, anchor: { screen, row: tops[screen] + at.row }, ...cells, col: at.col, width: d.width, height: d.height, png: d.png, held: d.held, kitty: o.kitty });
    bound();
    if (o.stay !== true) host.move(past(at, cells, o, host.size().cols));
  };

  /** Kitty's `d=a` and `d=i` take placements off the screen; the capital forms also free what was sent. */
  const kittyDelete = (keys: Keys): void => {
    const what = keys.get('d') ?? 'a';
    const id = Number(keys.get('i') ?? 0);
    const goes = (p: Held): boolean => 'screen' in p.anchor && (what.toLowerCase() === 'a' || (what.toLowerCase() === 'i' && p.kitty === id));
    held.splice(0, held.length, ...held.filter((p) => !goes(p)));
    if (what === what.toUpperCase()) stored.delete(id);
  };

  /** `data` is null for a picture sent past the pane's bound. */
  const kittyShow = (keys: Keys, data: string | null): void => {
    const action = keys.get('a') ?? 't';
    const id = Number(keys.get('i') ?? 0);
    if (action === 'p') {
      place(stored.get(id) ?? unread('a kitty picture placed before it was sent'), kittyBox(keys), kittyPlacing(keys));
      return;
    }
    const picture = data === null ? unread(letGo()) : safely(() => kittyPicture(keys, data), (d) => d);
    const answer = kittyAnswer(keys, picture);
    if (answer !== null) host.reply(answer);
    if (action === 't' && id > 0) stored.set(id, picture);
    if (action === 'T') place(picture, kittyBox(keys), kittyPlacing(keys));
    bound();
  };

  /** A kitty command; a picture sent in pieces is read once whole — its first piece carries the keys, the rest `m` —
   *  and bounded as one sent whole is. */
  const kitty = (body: string): void => {
    const given = kittyParts(body);
    const whole = chunks ?? { kind: 'kitty', keys: given.keys, parts: [], size: 0, over: false };
    take(whole, given.data);
    chunks = given.keys.get('m') === '1' ? whole : null;
    if (chunks !== null) return;
    if (whole.keys.get('a') === 'd') kittyDelete(whole.keys);
    else kittyShow(whole.keys, whole.over ? null : whole.parts.join(''));
  };

  const finish = (done: Open): void => {
    const body = done.parts.join('');
    if (done.over) place(unread(letGo()), {});
    else if (done.kind === 'kitty') kitty(body);
    else if (done.kind === 'sixel') place(safely(() => sixel(body), (d) => d), {}, { under: true });
    else {
      const read = safely(() => iterm2(body, host.size()), (picture) => ({ picture, box: {} }));
      if (read !== null) place(read.picture, read.box);
    }
  };

  const take = (o: Open, part: string): void => {
    o.size += part.length;
    if (o.size > WORKER.paneImageChars) {
      o.over = true;
      o.parts = [];
    } else if (part !== '') o.parts.push(part);
  };

  /** The rest of the sequence open in `text`; what follows it, or null where it goes on into the next chunk. */
  const inside = (o: Open, text: string): string | null => {
    const end = endIn(text, o.kind);
    if (end === null) {
      const cut = text.endsWith(ESC) ? 1 : 0;
      take(o, text.slice(0, text.length - cut));
      pending = text.slice(text.length - cut);
      return null;
    }
    take(o, text.slice(0, end.at));
    open = null;
    finish(o);
    return text.slice(end.at + end.length);
  };

  /** `text` up to the next picture sequence, through to the terminal; what follows its opening, or null at the end. */
  const outside = (text: string, through: (text: string) => void): string | null => {
    const start = startIn(text);
    if (start === null) {
      through(text);
      return null;
    }
    if ('cut' in start) {
      through(text.slice(0, start.cut));
      pending = text.slice(start.cut);
      return null;
    }
    through(text.slice(0, start.at));
    open = { kind: start.kind, parts: [], size: 0, over: false };
    return text.slice(start.at + start.length);
  };

  return {
    write: (bytes, through) => {
      let text: string | null = pending + bytes;
      pending = '';
      while (text !== null && text !== '') text = open === null ? outside(text, through) : inside(open, text);
    },
    left: (screen, index) => {
      for (const p of held) if ('screen' in p.anchor && p.anchor.screen === screen && p.anchor.row === tops[screen]) p.anchor = { kept: index };
      tops[screen] += 1;
    },
    cleared: (what) => {
      for (let i = held.length - 1; i >= 0; i -= 1) {
        const a = held[i]?.anchor;
        if (a === undefined || what === 'all' || ('screen' in a && a.screen === (what === 'alternate' ? 'alternate' : host.screen()))) held.splice(i, 1);
      }
    },
    shown: (retired, kept) => {
      const gone = held.filter((p) => 'kept' in p.anchor && p.anchor.kept < retired - kept);
      for (const p of gone) held.splice(held.indexOf(p), 1);
      return held.flatMap((p): PanePicture[] => {
        const a = p.anchor;
        if ('screen' in a && a.screen !== host.screen()) return [];
        const at = 'kept' in a ? a.kept : retired + a.row - tops[a.screen];
        return [{ id: p.id, at, col: p.col, cols: p.cols, rows: p.rows, width: p.width, height: p.height, ...(p.png === null ? { held: p.held ?? letGo() } : { png: p.png }) }];
      });
    },
  };
};
