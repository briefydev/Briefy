// The real client loop on a real terminal, mounted for a test (R27 in code). One harness, because two files
// driving the same loop with two copies of the same mount is two harnesses that drift — and the thing being
// driven is the product, so the way it is started has to be the product's own.
import { basename } from 'node:path';
import { fakeClient } from '../evals/frame-fixture.js';
import { fakeTerm } from './fake.js';
import { runClient } from './loop.js';
import type { BoardRow, FrontListResult } from '../core/rpc.js';
import type { ClientProps } from './session.js';
import type { Stamped } from '../core/events.js';
import { renderGrid } from '../core/cell.js';
import { createTerminal } from '../core/vt.js';
import { interpret } from '../core/vt-fixture.js';

/** The escape byte a terminal puts in front of every report it sends. */
const ESC_BYTE = 27;
const ESC = String.fromCharCode(ESC_BYTE);

/** What the daemon answers, what it is standing in, and what it was given at boot. `repos` may be a thunk, so a
 *  test can change the daemon's answer mid-run — the list after a project left, say. Absent, the daemon lists the
 *  folder the client stands in, which is what a daemon always does for an attached folder (`repo-rows.ts`). */
export type Stand = {
  readonly answer?: (method: string, params?: unknown) => unknown;
  readonly repos?: readonly unknown[] | (() => readonly unknown[]);
  readonly board?: readonly BoardRow[];
  /** The transcript's tail the daemon hands back on connect: what the conversation was before this boot. */
  readonly tail?: readonly Stamped[];
  readonly fronts?: FrontListResult | null;
  readonly terminals?: ClientProps['terminals'];
  readonly repo?: string;
  readonly size?: { readonly cols: number; readonly rows: number };
  /** The daemon refusing: the reason for a call it will not run, null for one it will. */
  readonly refuse?: (method: string, params?: unknown) => string | null;
  /** The layout the daemon kept for this folder (T20): what `status` answers on attach. */
  readonly sizes?: ClientProps['sizes'];
  /** Where an update stands as `status` said it at launch (the status line's pill). */
  readonly update?: ClientProps['update'];
  /** The first run's welcome card. */
  readonly welcome?: ClientProps['welcome'];
  /** How the client opens the daemon's socket again once `fake.die()` killed it (T36): absent, it never does. */
  readonly again?: ClientProps['again'];
  readonly reload?: ClientProps['reload'];
  readonly resume?: ClientProps['resume'];
  /** What `^V` reads: a test's own, never this machine's clipboard. */
  readonly clipboard?: ClientProps['clipboard']; readonly there?: ClientProps['there'];
  /** What the terminal admits to, over the 16-colour Clay one every other mount draws on. */
  readonly caps?: Partial<ClientProps['caps']>;
};

/** A mounted client: the daemon it is talking to, the terminal it is drawing on, and its frame. */
export type Mounted = {
  readonly fake: ReturnType<typeof fakeClient>;
  readonly term: ReturnType<typeof fakeTerm>;
  readonly app: ReturnType<typeof runClient>;
  readonly frame: () => readonly string[];
};

const reloadHooks = (o: Stand): Pick<ClientProps, 'reload' | 'resume' | 'clipboard' | 'there'> => ({ ...(o.clipboard === undefined ? {} : { clipboard: o.clipboard }), ...(o.there === undefined ? {} : { there: o.there }), ...(o.reload === undefined ? {} : { reload: o.reload }), ...(o.resume === undefined ? {} : { resume: o.resume }) });

/** What `status` said at launch beyond the defaults: the folder's kept layout, where an update stands. */
const statusKept = (o: Stand): Pick<ClientProps, 'sizes' | 'update'> => ({ ...(o.sizes === undefined ? {} : { sizes: o.sizes }), ...(o.update === undefined ? {} : { update: o.update }) });

export const mount = (o: Stand = {}): Mounted => {
  const here = o.repo ?? '/r/triage';
  const listed = (): readonly unknown[] => (typeof o.repos === 'function' ? o.repos() : (o.repos ?? [{ repo: here, name: basename(here), attached: true, tasks: 0, counts: {}, branch: 'main' }]));
  const fake = fakeClient((m, p) => (m === 'repos.list' ? listed() : m === 'repo.files' ? [] : (o.answer?.(m, p) ?? null)), o.refuse);
  const term = fakeTerm(o.size ?? { cols: 160, rows: 44 });
  const props: ClientProps = {
    client: fake.client,
    candidate: 'fake:model',
    repo: here,
    pending: [],
    fronts: o.fronts ?? null,
    board: [...(o.board ?? [])],
    profile: 'auto-edits',
    adapters: ['codex'],
    terminals: o.terminals ?? [],
    tail: [...(o.tail ?? [])],
    caps: { depth: '16', mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay', ...o.caps },
    ...statusKept(o),
    ...(o.welcome === undefined ? {} : { welcome: o.welcome }),
    ...(o.again === undefined ? {} : { again: o.again }),
    ...reloadHooks(o),
  };
  const app = runClient(props, term);
  const frame = (): readonly string[] => {
    app.flush();
    return app.frame();
  };
  return { fake, term, app, frame };
};

/** One left click at a cell, press and release, as a terminal sends it. `unflushed`: the loop paints it on its own
 *  clock, as it does for a real terminal — what a case that times the frame needs, where a flush would paint for it. */
export const click = (m: { readonly term: { readonly feed: (s: string) => void }; readonly app: { readonly flush: () => void } }, col: number, row: number, o: { readonly unflushed?: true } = {}): void => {
  m.term.feed(`${ESC}[<0;${String(col + 1)};${String(row + 1)}M`);
  m.term.feed(`${ESC}[<0;${String(col + 1)};${String(row + 1)}m`);
  if (o.unflushed !== true) m.app.flush();
};

/** A tick long enough for a fetch to land and the frame to be planned again. */
const SETTLE_MS = 60;
export const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, SETTLE_MS); });

/** Which write to the terminal first **showed** a state, counted as `term.written` counts them: the count stays open
 *  past every frame that does not show it yet — a refresh half landed, a reconnect not yet painted — and closes on the
 *  first that does. In writes, never milliseconds (AGENTS.md "Tests and evals", rule 3): a frame count is the same at
 *  any load. Read off the loop's own last frame after the write, never `frame()`, which would paint for the test.
 *  Armed before the input it counts from; a frame that never comes is an error after `giveUpMs`. */
export const paintedAt = (m: Mounted, shows: (rows: readonly string[]) => boolean, giveUpMs: number): Promise<number> => {
  if (!Number.isFinite(giveUpMs) || giveUpMs <= 0) return Promise.reject(new Error(`paintedAt: ${String(giveUpMs)} is no time to wait`));
  return new Promise((resolve, reject) => {
    let over = false;
    const end = (then: () => void): void => {
      if (over) return;
      over = true;
      off();
      clearTimeout(timer);
      then();
    };
    const off = m.term.onWrite(() => {
      const at = m.term.written.length;
      queueMicrotask(() => {
        if (shows(m.app.frame())) end(() => { resolve(at); });
      });
    });
    const timer = setTimeout(() => {
      end(() => { reject(new Error(`no frame showed it within ${String(giveUpMs)}ms:\n${m.app.frame().join('\n')}`)); });
    }, giveUpMs);
  });
};

/** The params of every call of one method the daemon received — what a test asserts instead of a screenshot. */
export const askedFor = (m: Mounted, method: string): readonly unknown[] => m.fake.asked.filter((a) => a.method === method).map((a) => a.params);

/** Which screen row a word is drawn on, and where in it — so a test clicks **what it can see** rather than a
 *  rectangle it worked out for itself, which is the rule the hit test is written to (E35). Two files were each
 *  writing it (R7, and jscpd is a gate). */
export const findText = (m: Mounted, text: string): { readonly row: number; readonly col: number } => {
  const rows = m.frame();
  const row = rows.findIndex((l) => l.includes(text));
  if (row < 0) throw new Error(`"${text}" is not on screen:\n${rows.join('\n')}`);
  return { row, col: (rows[row] ?? '').indexOf(text) };
};

/** The board's rows under Needs you, as drawn beside the chat. */
export const needingYou = (m: Mounted): readonly string[] => {
  const rows = m.frame(), from = rows.findIndex((l) => l.includes('▼ Needs you')), to = rows.findIndex((l, i) => i > from && / Working +\d/u.test(l));
  return from < 0 ? [] : rows.slice(from + 1, to).map((l) => (l.split('││').at(-1) ?? '').replace(/│$/u, '').trim()).filter((l) => l !== '');
};

/** The selected ID at the right edge of the approved narrow board inspector. */
export const litBoardId = (m: Mounted): string => /#\d+(?=\s*│)/u.exec(m.frame().join('\n'))?.[0] ?? '';

/** The screen as the terminal was **sent** it, never planned again for the asking as `frame` is: the real client paints
 *  only when a change asks for a frame, and a case about that must not paint one for it (task row 116). */
export const sent = (m: Mounted): readonly string[] => renderGrid(interpret(m.term.written.join(''), m.term.size()));

/** Replayed grids cannot expose Ghostty's semantic-prompt fresh-line or image indexing. Check parsed bytes too. */
const SCROLLING = /^[\n\u000b\u000c\u0084\u0085\u008d]$|^\u001b[DEM]$|^\u001b\[[\d;]*[STLM]$|^\u001b\]133;/u;
const SAFE_CONTROL = /^\u0007$|^\u001b\](?:0;|9;|11;|111(?:\u0007|\u001b\\)|22;|52;|8;)|^\u001b\[(?:[\d;:]*m|\?(?:25|7|1000;1003;1006|1004|2004|2026)[hl]|\?2026\$p|16t|c|>1u|<u)$/u;
const FRAME_START = /^(?:\u001b\[\?2026h)?(?:\u001b\[\?25l|\u001b\[\d+;\d+H\u001b\[\?25h)/u;

const safePicture = (sequence: string, at: { readonly saved: boolean }): boolean => {
  const kitty = /^\u001b_G([^;]*)(?:;|\u001b\\)/u.exec(sequence)?.[1];
  if (kitty !== undefined) return /(?:^|,)(?:a=[Ttpqd]|m=[01])(?:,|$)/u.test(kitty);
  return at.saved && /^\u001b(?:\[\d+;\d+H|\]1337;File=|Pq)/u.test(sequence);
};

const movesKitty = (sequence: string): boolean => {
  const kitty = /^\u001b_G([^;]*)(?:;|\u001b\\)/u.exec(sequence)?.[1] ?? '';
  return /(?:^|,)a=[Tp](?:,|$)/u.test(kitty) && !/(?:^|,)C=1(?:,|$)/u.test(kitty);
};

const frameProblem = (drawn: readonly string[], planned: readonly string[], once: readonly string[]): string => {
  const twice = once.filter((text) => drawn.filter((l) => l.includes(text)).length > 1);
  if (twice.length > 0) return `drew twice: ${twice.join(' · ')}`;
  const rows = once.map((text) => drawn.findIndex((l) => l.includes(text))).filter((row) => row >= 0);
  if (rows.some((row, i) => row < (rows[i - 1] ?? -1))) return 'drew a row above one meant before it';
  return drawn.join('\n') === planned.join('\n') ? '' : `is not the frame planned:\n${planned.join('\n')}\n--- drawn`;
};

/** The bytes a terminal reads, cut where it acts on them: an escape sequence whole — a CSI to its final byte, a string
 *  (OSC, DCS, APC, PM, SOS) to its BEL or ST, a charset designator with its one more byte — each control or other
 *  character alone, and a run of printable ASCII. A sequence a write cuts short waits for the next, however long, so a
 *  split picture's header is seen whole. `everyFrame` checks what lands between frames by these. */
const CUT = -1;
const FINAL_MIN = 0x40;
const FINAL_MAX = 0x7e;
const PRINTABLE_MIN = 0x20;
const DEL = 0x7f;
const BEL = '\u0007';
const ST = `${ESC}\\`;
const STRINGS: readonly string[] = [']', 'P', '_', '^', 'X'];
const DESIGNATORS: readonly string[] = ['(', ')', '*', '+', '%', '#', ' '];

const finalEnd = (text: string, from: number): number => {
  for (let i = from; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= FINAL_MIN && code <= FINAL_MAX) return i + 1;
  }
  return CUT;
};

const stringEnd = (text: string, from: number): number => {
  const bel = text.indexOf(BEL, from);
  const st = text.indexOf(ST, from);
  if (bel < 0 && st < 0) return CUT;
  return bel >= 0 && (st < 0 || bel < st) ? bel + BEL.length : st + ST.length;
};

const escapeEnd = (text: string, at: number): number => {
  const next = text[at + 1];
  const from = at + 1 + 1;
  if (next === undefined) return CUT;
  // A doubled escape: the first began nothing.
  if (next === ESC) return at + 1;
  if (next === '[') return finalEnd(text, from);
  if (STRINGS.includes(next)) return stringEnd(text, from);
  if (DESIGNATORS.includes(next)) return from < text.length ? from + 1 : CUT;
  return from;
};

const printable = (code: number): boolean => code >= PRINTABLE_MIN && code < DEL;

const plainEnd = (text: string, at: number): number => {
  const code = text.codePointAt(at) ?? 0;
  if (!printable(code)) return at + String.fromCodePoint(code).length;
  let end = at;
  while (end < text.length && printable(text.charCodeAt(end))) end += 1;
  return end;
};

export const splitter = (): ((bytes: string, see: (sequence: string) => void) => void) => {
  let held = '';
  return (bytes, see) => {
    const text = held + bytes;
    held = '';
    for (let at = 0; at < text.length;) {
      const end = text[at] === ESC ? escapeEnd(text, at) : plainEnd(text, at);
      if (end === CUT) {
        held = text.slice(at);
        return;
      }
      see(text.slice(at, end));
      at = end;
    }
  };
};

/** Every frame the client writes, read as a terminal draws it and checked as it lands — mid-animation ones too, so a row
 *  drawn twice for a moment fails where the last frame is right (the owner's rows drawn twice and spilled, 2026-10-24).
 *  A write is broken where the terminal's screen is not the frame the loop planned (a cell spilled, a row the diff left
 *  behind), or where a row the case means `once` is on it twice or above one listed before it — `once` is top to bottom.
 *  Armed before what it watches; what was written before it is read first, write by write, including between-frame
 *  controls whose effects replay does not model. This extends g145's guard with a test-only byte observer. */
export const everyFrame = (m: Mounted, once: readonly string[]): { readonly writes: () => number; readonly broken: () => readonly string[] } => {
  let size = m.term.size();
  const screen = createTerminal(size);
  const split = splitter();
  let writes = 0;
  const broken: string[] = [];
  const at = { saved: false };
  let frame = false;
  const inspect = (sequence: string): void => {
    if (SCROLLING.test(sequence) || movesKitty(sequence)) {
      broken.push(`write ${String(writes + 1)} unsafe terminal output: ${JSON.stringify(sequence)}`);
      return;
    }
    if (sequence === `${ESC}7` && !at.saved) at.saved = true;
    else if (sequence === `${ESC}8` && at.saved) at.saved = false;
    else if (!(frame || SAFE_CONTROL.test(sequence) || safePicture(sequence, at))) {
      broken.push(`write ${String(writes + 1)} unsafe terminal output: ${JSON.stringify(sequence)}`);
    }
  };
  const read = (bytes: string): void => {
    const now = m.term.size();
    if (now.cols !== size.cols || now.rows !== size.rows) screen.resize(now);
    size = now;
    // emit's existing wrappers identify its writes without adding a marker to the frame bytes.
    frame = FRAME_START.test(bytes);
    screen.write(bytes);
    split(bytes, inspect);
  };
  for (const bytes of m.term.written) read(bytes);
  m.term.onWrite((bytes) => {
    read(bytes);
    // The loop keeps the frame it wrote just after the write (`paint.ts paintNow`): it is read once that is done.
    queueMicrotask(() => {
      writes += 1;
      const drawn = renderGrid(screen.grid());
      const why = frameProblem(drawn, m.app.frame(), once);
      if (why !== '') broken.push(`write ${String(writes)} ${why}\n${drawn.join('\n')}`);
    });
  });
  return { writes: () => writes, broken: () => at.saved ? [...broken, 'picture did not restore its cursor'] : broken };
};

/** One click on a word that is on screen: found where the frame drew it, then pressed. */
export const clickOn = (m: Mounted, text: string): void => {
  const at = findText(m, text);
  click(m, at.col, at.row);
};

/** The claim every pointer case makes (M1): **the click and the key did the same thing**. What is asserted is
 *  that the daemon received the same call from both mounts — not that either of them did something, which is
 *  the weaker check that would let a half-wired dialog through. */
export const agreed = (byClick: Mounted, byKey: Mounted, method: string): readonly unknown[] => {
  const got = askedFor(byClick, method);
  if (JSON.stringify(got) !== JSON.stringify(askedFor(byKey, method))) throw new Error(`the pointer asked ${JSON.stringify(got)}; the key asked ${JSON.stringify(askedFor(byKey, method))}`);
  return got;
};

/** The turn the daemon runs for a line the client passed on, put back on the bus exactly as `harness/front.ts`'s
 *  `local()` emits it: started, the answer, done. Every client-side drive of a **command** needs this — without
 *  it nothing ever reaches the conversation and a gate about where answers land would pass on an empty screen.
 *  One owner, two drivers (R7): `engine/outcomes.test.ts` and E81. */
export const daemonAnswers = (m: Mounted, o: { readonly kind: 'chat' | 'command'; readonly input: string; readonly text: string }): void => {
  const turnId = 'drive';
  const events: readonly Stamped[] = [
    { type: 'turn.started', turnId, kind: o.kind, input: o.input, seq: 1, at: 1, repo: '' },
    { type: 'turn.delta', turnId, text: o.text, seq: 2, at: 1, repo: '' },
    { type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 1, repo: '' },
  ];
  for (const e of events) m.fake.emit(e);
  m.app.flush();
};

/** Events off the daemon's bus, as they arrive: put on the client and drawn. */
export const emitted = (m: Mounted, ...events: readonly Stamped[]): void => {
  for (const e of events) m.fake.emit(e);
  m.app.flush();
};

/** A line typed into the composer and sent, the way it is typed. */
export const typeLine = (m: Mounted, line: string): void => {
  m.term.feed(`${line}\r`);
  m.app.flush();
};

/** The same line **one key at a time**, then Enter — what a hand does, where `typeLine` is what a paste does.
 *  The difference is not cosmetic: a paste never passes through the key table, so a key a dialog eats is
 *  invisible to a test that pastes. Row 10 of the 2026-09-22 drive lived in exactly that gap. */
export const hand = (m: Mounted, line: string): void => {
  for (const ch of line) {
    m.term.feed(ch);
    m.app.flush();
  }
  m.term.feed('\r');
  m.app.flush();
};

/** A client whose daemon refuses one method, with the reason it gives: what a case about a refusal mounts. */
export const mountRefusing = (method: string, why: string): Mounted => mount({ refuse: (m) => (m === method ? why : null) });

/** The crew lists working workers until its filter says otherwise (2026-11-11): the way a person sees a finished or
 *  stopped one is the header's dropdown and `All`. Clicked as they would click it. */
export const everyWorker = async (m: Mounted): Promise<void> => {
  clickOn(m, '▾');
  await settle();
  clickOn(m, 'All');
  await settle();
};
