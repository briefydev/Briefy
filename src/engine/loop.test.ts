// The client, bytes in and frames out on a fake terminal (UITodo WP-B5): what the framework's tests asserted
// through a rendered tree is asserted here through the loop — the same keys, the same events, the same rows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from './loop.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { clientLogFrom, mount, noRun, oneRun, send, sgrReport, until } from './loop-fixture.js';
import { UI } from '../core/budgets.js';
import { WHEEL_MS } from './wheel.js';
import type { Stamped } from '../core/events.js';
import * as clientStalls from '../core/stalls.js';
import { LAG_SAMPLE_MS } from './stalls.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import { boardRow } from '../evals/board-fixture.js';
import * as inspector from '../ui/screens/board-inspector.js';
import { widthOf } from '../ui/paint/model.js';

const ESC = '\u001b';
/** The SGR button code of a wheel notch up. */
const WHEEL_UP = 64;
/** The SGR button code of a wheel notch down. */
const WHEEL = 65;
type Scrolled = { readonly spin: (reports: number) => void; readonly back: () => number; readonly frames: () => number };
/** A client whose conversation is longer than its pane, under fake timers: wheel reports in, how far back the pane is
 *  and how many frames were written out. */
const scrolling = async (body: (o: Scrolled) => Promise<void>): Promise<void> => {
  vi.useFakeTimers();
  try {
    const { term, app } = mount({ tail: Array.from({ length: 100 }, (_, i): Stamped => ({ type: 'turn.started', turnId: `t${String(i)}`, kind: 'chat', input: `line ${String(i)}`, seq: i + 1, at: i })) });
    app.flush();
    await vi.advanceTimersByTimeAsync(UI.inputPaintMs);
    let frames = 0;
    const off = term.onWrite(() => { frames += 1; });
    await body({ spin: (reports) => { term.feed(sgrReport(WHEEL_UP, 40, 10).repeat(reports)); }, back: () => app.regionAt(40, 10)?.back ?? 0, frames: () => frames });
    off();
    app.quit();
  } finally {
    vi.useRealTimers();
  }
};

/** How far the held clock jumps after each input's budget: far past anything a paint could take. */
const JUMP_MS = 5_000;

/** The original overdue sample, past `UI.lagMs`, now supplied without blocking the runner. */
const BLOCK_MS = 250;
/** A second of a held clock: twenty ticks, each landing when due. */
const QUIET_MS = 1000;
/** Ticks to let the sampler take before the block: one sets the reference, one more is margin. */
const TICKS_FIRST = 2;

/** The tab strip as the frame draws it: the first row past the sidebar, its air collapsed. */
const strip = (frame: string): string => (frame.split('\n')[0] ?? '').split('│')[1]?.replace(/\s+/gu, ' ').trim() ?? '';

describe('the client on the engine', () => {
  it('writes turn marks only for the linear screen-reader conversation, including chat turn end', () => {
    for (const reader of [false, true]) {
      const { fake, term, app } = mount({ caps: { ...TEST_CAPS, reader } });
      try {
        const marks = (): string[] => term.written.filter((bytes) => bytes.includes(']133;'));
        const started = marks();
        term.written.length = 0;
        fake.emit({ type: 'turn.started', turnId: 'marks', kind: 'chat', input: 'hi', seq: 1, at: 0 });
        fake.emit({ type: 'turn.delta', turnId: 'marks', text: 'hello ', seq: 2, at: 0 });
        fake.emit({ type: 'turn.done', turnId: 'marks', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 0 });
        app.flush();
        expect(marks()).toEqual(reader ? [`${ESC}]133;C\u0007`, `${ESC}]133;D;0\u0007`, `${ESC}]133;A\u0007`] : []);
        expect(started).toEqual(reader ? [`${ESC}]133;A\u0007`] : []);
      } finally {
        app.quit();
      }
    }
  });

  it('says a sent line is being worked on until its turn starts, and stops saying so when it is answered with none', async () => {
    const answer = Promise.withResolvers<unknown>();
    const { fake, term, app, frame } = mount({}, (method) => (method === 'turn.run' ? answer.promise : null));
    try {
      send(term, 'why is it red');
      expect(frame()).toContain('Getting your line ready…');
      fake.emit({ type: 'front.waiting', lines: [{ input: 'why is it red', since: 0 }], seq: 1, at: 0 });
      expect(frame()).toContain('Waiting: the chat is busy…');
      fake.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why is it red', seq: 2, at: 0 });
      expect(frame()).toContain('Thinking…');
      expect(frame()).not.toContain('Waiting: the chat is busy');
    } finally { app.quit(); }
    // Answered with no turn begun, as a refusal is.
    const late = Promise.withResolvers<unknown>();
    const no = mount({}, (method) => (method === 'turn.run' ? late.promise : null));
    try {
      send(no.term, 'why is it red');
      expect(no.frame()).toContain('Getting your line ready…');
      late.resolve(null);
      await until(() => !no.frame().includes('Getting your line ready…'));
    } finally { no.app.quit(); }
  });

  it('shows the welcome, streams a reply as blocks, queues while busy, takes the line back with ↑, and sends Enter as turn.run', async () => {
    const { fake, term, app, frame } = mount();
    // The cockpit has no banner and no hint bar — the brief permits no region it does not name. What is always
    // there is the sidebar's two halves and the line you type into.
    expect(frame()).toContain('repos');
    expect(frame()).toContain('workers');
    expect(frame()).toContain('❯');
    fake.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0 });
    // A word still being written is drawn once it is whole (task row 81): the blank after `there` says it is.
    fake.emit({ type: 'turn.delta', turnId: 't1', text: '**hello** there ', seq: 2, at: 0 });
    // Your turn is a line behind the prompt glyph, on the left margin, with no clock over it (2026-09-07).
    expect(frame()).toContain('❯ hi');
    expect(frame()).not.toMatch(/you {2}\d{2}:\d{2}/u);
    expect(frame()).toContain('hello there▍');
    send(term, 'ok');
    noRun(fake);
    term.feed('[A');
    expect(frame()).toContain('❯ ok');
    term.feed('\r');
    fake.emit({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 5, totalMs: 9, seq: 3, at: 0 });
    app.flush();
    await oneRun(fake);
    app.quit();
  });

  /** A client standing in `/r/empty`, with every `turn.run` it sends kept for the assertion. */
  const inEmptyFolder = (): ReturnType<typeof mount> & { readonly asked: unknown[] } => {
    const asked: unknown[] = [];
    const mounted = mount({ repo: '/r/empty' }, (method, params) => {
      if (method === 'turn.run') asked.push(params);
      return method === 'repo.attach' ? { repo: '/r/empty', folder: '/r/empty', candidate: 'fake:model', adapters: [] } : method === 'profile.get' ? 'auto-edits' : null;
    });
    return { ...mounted, asked };
  };

  /** The line's turn as a daemon that grows the folder under it says it (item 17): started, its filing's git card — one
   *  naming its call — answered, the folder born and kept, the filing's own answer `said`, the turn over. */
  const grownUnder = (fake: ReturnType<typeof mount>['fake'], said: string): void => {
    fake.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'add a README', seq: 1, at: 0 });
    fake.emit({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'delegate', input: {}, seq: 2, at: 0 });
    fake.emit({ type: 'question.asked', questionId: 'init:/r/empty', text: 'is an empty folder with no git project. Make it one?', options: ['y', 'n'], kind: 'question', callId: 'c1', seq: 3, at: 0 });
    fake.emit({ type: 'question.answered', questionId: 'init:/r/empty', answer: 'y', seq: 4, at: 0 });
    fake.emit({ type: 'repo.initialised', folder: '/r/empty', files: 0, ignored: false, how: 'card', kept: true, seq: 5, at: 0 });
    fake.emit({ type: 'tool.result', turnId: 't1', callId: 'c1', name: 'delegate', output: said, ms: 1, seq: 6, at: 0 });
    fake.emit({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 5, totalMs: 9, seq: 7, at: 0 });
  };
  /** `inEmptyFolder`, and `add a README` sent from the composer. */
  const sentGrowing = async (): Promise<ReturnType<typeof inEmptyFolder>> => {
    const mounted = inEmptyFolder();
    send(mounted.term, 'add a README');
    await until(() => mounted.asked.length === 1);
    return mounted;
  };
  /** How many times the client attached: what a re-attach after the turn adds one to. */
  const attaches = (fake: ReturnType<typeof mount>['fake']): number => fake.calls.filter((m) => m === 'repo.attach').length;

  /** The composer's own row: the lowest `❯ ` on the frame — the echoed line above it opens with the same mark. */
  const composerOf = (frame: () => string): string => frame().split('\n').filter((r) => r.includes('❯ ')).at(-1) ?? '';
  /** The composer after the turn, then after ↑ once and twice: the line once in the history is the same line both times. */
  const recalled = (m: { readonly term: ReturnType<typeof mount>['term']; readonly app: ReturnType<typeof mount>['app']; readonly frame: () => string }): readonly string[] => {
    m.app.flush();
    const after = composerOf(m.frame);
    m.term.feed('\u001b[A');
    const once = composerOf(m.frame);
    m.term.feed('\u001b[A');
    return [after, once, composerOf(m.frame)].map((row) => row.slice(row.indexOf('❯ ')).split('│')[0]?.trim() ?? '');
  };
  const LINE_BACK = ['❯ Ask Briefy, or / for commands', '❯ add a README', '❯ add a README'];
  /** The line sent once and back in the history, not the composer; then the window closed. */
  const sentOnceInHistory = (mounted: Awaited<ReturnType<typeof sentGrowing>>): void => {
    expect({ asked: mounted.asked, composer: recalled(mounted) }).toEqual({ asked: [{ input: 'add a README' }], composer: LINE_BACK });
    mounted.app.quit();
  };

  // Item 17 (the first-time walk, 2026-11-28): the daemon grows the folder under the line and files it in the line's own
  // turn, so the line goes out once and the window attaches to the grown folder after the turn, never inside it — and the
  // re-attach is to the folder it stood in: one tab, not a second one on nothing. The corner says the birth, no send.
  it('sends a line once when its folder grows under it, and attaches again only after its turn', async () => {
    const { asked, fake, app, frame } = await sentGrowing();
    const before = attaches(fake);
    grownUnder(fake, '→ implement #1 · add a README');
    await until(() => attaches(fake) === before + 1);
    await until(() => frame().includes('is a git project now'));
    expect({ asked, promised: frame().includes('your task goes out next'), strip: strip(frame()) }).toEqual({ asked: [{ input: 'add a README' }], promised: false, strip: 'briefy + ▸ agents' });
    app.quit();
  });

  // Piece 10 of the cards step (the owner's answer): a line stopped before its work starts is not put back in the composer.
  // It stays in the history, where ↑ brings it back — once, as it was typed — and it is sent once.
  it('leaves a line stopped while its folder grew in the history, not the composer, and sends it once', async () => {
    const mounted = await sentGrowing();
    grownUnder(mounted.fake, 'tool call cancelled');
    sentOnceInHistory(mounted);
  });

  // …and Esc twice under the git card (the card put away, then the turn stopped): nothing is set up, nothing is sent again.
  it('leaves a line whose git card was put away and turn stopped in the history, not the composer', async () => {
    const mounted = await sentGrowing();
    mounted.fake.emit({ type: 'question.asked', questionId: 'init:/r/empty', text: 'set up a safety net?', options: ['set it up', 'not now'], kind: 'question', seq: 1, at: 0 });
    mounted.fake.emit({ type: 'question.answered', questionId: 'init:/r/empty', answer: 'not now', seq: 2, at: 0 });
    mounted.fake.emit({ type: 'turn.error', turnId: 't1', message: 'stopped', seq: 3, at: 0 });
    sentOnceInHistory(mounted);
  });

  it('says a card\'s answer once the daemon said ok, and the refusal alone when it did not (#79, 2026-09-20)', async () => {
    const card = { questionId: 'p-9', text: 'worker-3: run: cat > /tmp/x', options: ['allow', 'deny', 'always'], kind: 'permission' as const, taskId: '79', repo: '/o/sites' };
    const { fake, term, app, frame } = mount({ repo: '/o/sites', pending: [card] });
    expect(frame()).toContain('worker-3');
    term.feed('y');
    expect(fake.calls).not.toContain('question.answer');
    term.feed('\r');
    await until(() => frame().includes('allowed once'));
    expect(fake.asked.find((a) => a.method === 'question.answer')).toEqual({ method: 'question.answer', params: { questionId: 'p-9', answer: 'allow', repo: '/o/sites' } });
    expect(frame()).toContain('#79 · allowed once');
    app.quit();
    // The same key, refused by the daemon: the corner reads the refusal, and never the answer it did not take.
    const refusing = fakeClient(() => null);
    const client = { ...refusing.client, call: (method: string, params?: unknown) => refusing.client.call(method, params).then(() => ({ ok: false as const, error: 'no such question' })) };
    const again = mount({ repo: '/o/sites', pending: [card], client });
    expect(again.frame()).toContain('worker-3');
    again.term.feed('y');
    again.term.feed('\r');
    await until(() => again.frame().includes('rejected: no such question'));
    expect(again.frame()).not.toContain('allowed once');
    again.app.quit();
  });

  it('says another repo waits where there is room for neither the sidebar nor the board', () => {
    const { fake, term, app, frame } = mount({ repo: '/o/checker' });
    term.resize({ cols: 56, rows: 20 });
    fake.emit({ type: 'question.asked', questionId: 'net-1', text: 'reach unpkg.com?', options: ['once', 'no'], seq: 1, at: 1, repo: '/o/kanban' });
    expect(frame()).toContain('all idle · kanban asks you');
    app.quit();
  });

  it('gives a card of another repo no key of this window, and says that repo waits', () => {
    const { fake, term, app, frame } = mount({ repo: '/o/checker' });
    fake.emit({ type: 'question.asked', questionId: 'net-1', text: '#3 wants to reach unpkg.com', options: ['once', 'always', 'no'], taskId: '3', kind: 'question', seq: 1, at: 1, repo: '/o/kanban' });
    expect(frame()).not.toContain('unpkg.com');
    expect(frame()).toContain('#3 in kanban asks');
    term.feed('1');
    term.feed('\r');
    expect(fake.asked.filter((a) => a.method === 'question.answer')).toEqual([]);
    app.quit();
  });

  it('says a line refused by a socket that died under it — the one turn.run refusal no event carries (T36)', async () => {
    const dead = fakeClient(() => null);
    const client = { ...dead.client, call: (method: string, params?: unknown) => dead.client.call(method, params).then((r) => (method === 'turn.run' ? { ok: false as const, error: 'disconnected' } : r)) };
    const { term, app, frame } = mount({ client });
    send(term, 'open linkedin.com');
    await until(() => frame().includes('rejected: disconnected'));
    app.quit();
  });

  it('opens the command menu on / and selects budget settings with Tab', async () => {
    const { fake, term, app, frame } = mount();
    term.feed('/bud');
    expect(frame()).toContain('/budget');
    expect(frame()).toContain('commands');
    term.feed('\t');
    app.flush();
    await until(() => fake.calls.includes('settings.get'));
    expect(frame()).toContain('Settings · demo');
    expect(fake.calls).toContain('settings.get');
    noRun(fake);
    app.quit();
  });

  // **The menu is the help** (pass 4 §1). `/help` used to print the whole registry into the conversation; it
  // opens the list you would have opened yourself, with the arrows on it, and asks the daemon nothing.
  it('opens the menu on /help instead of printing the registry', () => {
    const { fake, term, app, frame } = mount();
    send(term, '/help');
    // The menu is the dock's rows above the composer (`dock-above.ts`), the bar on the first: `/diff` with its
    // description in the column after the name, `/merge` under it — and no key row of its own, as the reference
    // draws none; the composer's line under it is what runs the row.
    expect(frame()).toMatch(/\/diff <id>\s+Show what a task…/u);
    expect(frame()).toContain('/merge');
    expect(frame()).not.toContain('↵ run');
    noRun(fake);
    app.quit();
  });

  it('opens a target form for a bare command and preserves complete typed shortcuts', async () => {
    const { fake, term, app, frame } = mount();
    send(term, '/tell');
    noRun(fake);
    expect(frame()).toContain('Send instructions');
    term.feed('\u001b');
    await until(() => !frame().includes('Send instructions'));
    expect(frame()).not.toContain('Send instructions');
    send(term, '/tell 2 do it again');
    app.flush();
    await oneRun(fake);
    app.quit();
  });

  it('turns a dropped file into a mention instead of a wall of escaped text', () => {
    const { term, app, frame } = mount({ repo: process.cwd() });
    term.feed(`${process.cwd()}/package.json`);
    expect(frame()).toContain('@package.json');
    app.quit();
  });

  it('says so when a chord is bound to nothing', () => {
    const { term, app, frame } = mount();
    term.feed('');
    expect(frame()).toContain('^X is not bound');
    app.quit();
  });

  it('turns a lone escape into the Esc key once the terminal has had its moment (the flush timer)', async () => {
    const { term, app, frame } = mount();
    term.feed('/bud');
    expect(frame()).toContain('/budget');
    term.feed('\u001b');
    // Still open: the escape might be the start of a sequence.
    expect(frame()).toContain('/budget');
    await until(() => !frame().includes('/budget'));
    expect(frame()).not.toContain('/budget');
    app.quit();
  });

  it('clears the draft on a quick `Esc Esc` — two presses inside the escape window are one key (T66 row 5)', async () => {
    const { term, app, frame } = mount();
    term.feed('[');
    expect(frame()).toContain('❯ [');
    term.feed('\u001b');
    term.feed('\u001b');
    await until(() => !frame().includes('❯ ['));
    expect(frame()).not.toContain('❯ [');
    app.quit();
  });

  it('draws only what changed: a keystroke costs a row, not a screen', () => {
    const { term, app, frame } = mount();
    frame();
    const before = term.written.length;
    term.feed('a');
    frame();
    const wrote = term.written.slice(before).join('');
    expect(wrote.length).toBeLessThan(200);
    expect(wrote).toContain('a');
    app.quit();
  });

  it('writes one frame for a burst of wheel reports, and pays the rest on the wheel’s own clock', () => scrolling(async ({ spin, back, frames }) => {
    spin(40);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames()).toBe(1);
    expect(back()).toBe(UI.wheelLines);
    await vi.advanceTimersByTimeAsync(WHEEL_MS);
    expect(frames()).toBe(2);
    expect(back()).toBeGreaterThan(UI.wheelLines);
  }));

  it('is at rest two display frames after the last wheel report, however long the scroll was', () => scrolling(async ({ spin, back, frames }) => {
    const DISPLAY_MS = 16;
    const CHUNK = 8;
    const CHUNKS = 10;
    for (let i = 0; i < CHUNKS; i += 1) {
      if (i > 0) await vi.advanceTimersByTimeAsync(DISPLAY_MS);
      spin(CHUNK);
    }
    await vi.advanceTimersByTimeAsync(DISPLAY_MS + DISPLAY_MS);
    expect(back()).toBe(UI.wheelLines + CHUNKS * CHUNK - 1);
    const drawn = frames();
    await vi.advanceTimersByTimeAsync(DISPLAY_MS + DISPLAY_MS);
    expect(frames()).toBe(drawn);
  }));

  it('repaints everything after a resize and after a hand-over', async () => {
    const { term, app, frame } = mount();
    frame();
    term.resize({ cols: 80, rows: 24 });
    expect(frame().split('\n')).toHaveLength(24);
    const before = term.written.length;
    term.feed('');
    await until(() => term.handedOver.length > 0 || term.written.length > before);
    app.quit();
  });

  // The owner's "sometimes it's stopped" left no trace anywhere (2026-09-16). The detector is wired into the
  // running loop — not only built — so a block a person would feel leaves a line they can paste.
  //
  // A loaded real clock caused the quiet-path flake (2026-09-18). Supply both on-time and overdue samples
  // on the held clock; keep the mounted interval, detector, formatter and client.log writer real.
  it('says nothing while the loop keeps time — on a held clock, where every tick lands when due', async () => {
    vi.useFakeTimers();
    const logged = vi.spyOn(clientStalls, 'logClient');
    const { app } = mount();
    try {
      await vi.advanceTimersByTimeAsync(QUIET_MS);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      app.quit();
      logged.mockRestore();
      vi.useRealTimers();
    }
  });

  // The owner's client read a mouse at 22:04:30 and the screen did not change (2026-10-18). Every kind of input
  // schedules its own paint, which answers it inside the budget whether or not it had anything to draw: on a held
  // clock, each gets one budget's worth of the loop and then the clock jumps far past it, so an input no paint
  // answered would be said, at the next paint, as an `input→paint` of seconds.
  it('answers every kind of input with a paint inside the budget, on a held clock', async () => {
    const written = clientLogFrom({ timers: true });
    try {
      const { term, app } = mount();
      await vi.advanceTimersByTimeAsync(UI.inputPaintMs);
      const inputs = ['a', `${ESC}[200~pasted${ESC}[201~`, sgrReport(0, 40, 10), sgrReport(0, 40, 10, 'm'), sgrReport(35, 41, 11), sgrReport(WHEEL, 40, 10), `${ESC}[O`, `${ESC}[I`, 'b'];
      const before = term.written.length;
      for (const bytes of inputs) {
        term.feed(bytes);
        await vi.advanceTimersByTimeAsync(UI.inputPaintMs);
        vi.setSystemTime(Date.now() + JUMP_MS);
      }
      expect(written().filter((l) => l.includes('input→paint'))).toEqual([]);
      // …and what could be drawn was: the keys and the paste are in the composer.
      expect(term.written.slice(before).join('')).toContain('pasted');
      expect(app.frame().join('\n')).toMatch(/apastedb/u);
      app.quit();
    } finally {
      vi.useRealTimers();
    }
  });

  const overdueSample = async (bytes: string, lastInput: string): Promise<void> => {
    const written = clientLogFrom({ timers: true });
    const logged = vi.spyOn(clientStalls, 'logClient');
    const { term, app } = mount();
    try {
      await vi.advanceTimersByTimeAsync(LAG_SAMPLE_MS * TICKS_FIRST);
      expect(logged).not.toHaveBeenCalled();
      term.feed(bytes);
      app.flush();
      // Supply one late sample without holding the runner's real event loop.
      vi.setSystemTime(Date.now() + BLOCK_MS);
      await vi.advanceTimersByTimeAsync(LAG_SAMPLE_MS);
      // …and the code that held it, read off the engine's own stacks (`core/held-by.ts`, 2026-10-23): whatever ran here.
      const said = `${new Date().toISOString()} stall lag 250ms · last input ${lastInput} · pending rpc none · frame plan 0ms paint 0ms write 0ms · held by `;
      expect(logged).toHaveBeenCalledOnce();
      const line = String(logged.mock.calls[0]?.[0]);
      expect(line.startsWith(said) && line.length > said.length).toBe(true);
      await vi.advanceTimersByTimeAsync(LAG_SAMPLE_MS);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(written()).toEqual([line]);
    } finally {
      app.quit();
      logged.mockRestore();
      vi.useRealTimers();
    }
  };

  it('leaves one line in client.log, naming the lag, when the loop is blocked past the budget', async () => {
    await overdueSample('', 'none');
  });

  it('leaves one line in client.log, naming the lag, when the loop is blocked past the budget with a key one sample before', async () => {
    await overdueSample('x', 'key "x" 300ms ago');
  });
});

describe('motion in the loop (UITodo C0, C3, C4, C5), on a held clock', () => {
  const ESCAPE_MS = 50;
  const A_SECOND = 1000;
  /** The star's open frames: the still `✳` is what reduced motion draws, and `·` is every row's separator too. */
  const BREATHING = /[✢✶✻]/u;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });
  /** One frame of the clock — the event batch drains, a tick advances the tweens — plus the millisecond a paint
   *  scheduled inside a timer waits before it runs, under this clock as under the real one. */
  const frames = async (n: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(FRAME_MS * n);
    await vi.advanceTimersByTimeAsync(1);
  };
  const drawn = (app: Client): number => app.frame().filter((row) => row.trim() !== '').length;
  const glyphAt = (app: Client): string => app.frame().find((row) => row.includes('thinking'))?.match(BREATHING)?.[0] ?? '';
  const turnStarted = { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'hi', seq: 1, at: 0 } as const;

  it.each(['on', 'off'])('wakes an idle board for pointer inspection and cancels it on input with motion %s', async (motion) => {
    vi.stubEnv('BRIEFY_MOTION', motion);
    vi.stubEnv('BRIEFY_REDUCE_MOTION', motion === 'on' ? 'off' : 'on');
    const { fake, term, app } = mount({ board: [
      { ...boardRow(0, 'done'), summary: 'selected result' },
      { ...boardRow(1, 'done'), summary: 'hovered result' },
    ] });
    term.resize({ cols: 160, rows: 44 });
    const built = vi.spyOn(inspector, 'inspectorHead');
    try {
      await vi.advanceTimersByTimeAsync(A_SECOND);
      const point = () => {
        const y = app.frame().findIndex((row) => row.includes('task 2:'));
        const x = app.frame()[y]?.lastIndexOf('task 2:') ?? -1;
        if (x < 0) throw new Error('missing drawn row');
        return { x: x + 1, y };
      };
      const text = () => app.frame().join('\n');
      const selectedInspection = () => {
        expect(text()).toContain('selected result');
        expect(text()).not.toContain('hovered result');
        expect(built.mock.calls).toEqual([]);
      };
      const cancels = ['z', `${ESC}[200~pasted${ESC}[201~`, sgrReport(WHEEL, point().x, point().y), sgrReport(35, 0, 0), `${ESC}[O`];
      for (const cancel of cancels) {
        term.feed(sgrReport(35, 0, 0));
        const p = point();
        const calls = [...fake.calls];
        built.mockClear();
        term.feed(sgrReport(35, p.x, p.y));
        await frames(0);
        selectedInspection();
        await vi.advanceTimersByTimeAsync(A_SECOND);
        expect(text()).toContain('hovered result');
        expect(text()).not.toContain('selected result');
        expect(built.mock.calls).toEqual([]);
        expect(fake.calls).toEqual(calls);
        const picked = app.plan().flatMap(({ row }) => row?.cells.filter((cell) => cell.surface === 'pick').map((cell) => cell.text) ?? []).join('');
        expect(picked).toContain('task 1:');
        expect(picked).not.toContain('task 2:');
        term.feed(cancel);
        await frames(0);
        selectedInspection();
        expect(app.frame()).toHaveLength(44);
        expect(app.frame().map(widthOf)).toEqual(Array.from({ length: 44 }, () => 160));
        await vi.advanceTimersByTimeAsync(A_SECOND);
        selectedInspection();
      }
      expect(text()).toContain('zpasted');
    } finally { app.quit(); built.mockRestore(); }
  });
  it('under BRIEFY_REDUCE_MOTION a popup is whole at once, no clock starts for it, and a glyph never moves', async () => {
    vi.stubEnv('BRIEFY_REDUCE_MOTION', '1');
    const { fake, term, app } = mount();
    // The one timer a quiet client keeps is the stall detector's sampler (`stalls.ts`); the popup adds none.
    const quiet = vi.getTimerCount();
    term.feed('/');
    await frames(0);
    const whole = drawn(app);
    expect(vi.getTimerCount()).toBe(quiet);
    await frames(1);
    expect(drawn(app)).toBe(whole);
    term.feed(ESC);
    await vi.advanceTimersByTimeAsync(ESCAPE_MS + 1);
    fake.emit(turnStarted);
    await frames(1);
    // The ages still count at four a second while a turn runs; the star that would breathe under it never does.
    await vi.advanceTimersByTimeAsync(A_SECOND);
    expect(glyphAt(app)).toBe('');
    app.quit();
  });
});
