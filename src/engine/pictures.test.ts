// T18 row 9, driven: a picture a call gave back reaches the pane — as a box the painter draws over once the
// terminal has said it draws pictures, and as one line saying its size until it has.
import { describe, expect, it, vi } from 'vitest';
import * as processes from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { boardRow } from '../evals/board-fixture.js';
import { pngOf } from '../evals/png-fixture.js';
import { click, clickOn, emitted, everyFrame, mount, splitter, type Stand } from './drive-fixture.js';
import { pointerStand, stand, taskStarted } from './loop-fixture.js';
import { createTerminal } from '../core/vt.js';
import { screenView } from '../core/frame.js';
import { screenResult } from '../core/rpc.js';
import { selectedIn } from '../ui/cockpit-tree.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import { ASK_IMAGES, pictureBytes } from '../ui/images.js';
import { notify } from '../ui/notify.js';
import { paths } from '../core/paths.js';
import { iconCell } from '../ui/paint/icons.js';
import { paintRow } from '../ui/paint/paint.js';
import { row } from '../ui/paint/model.js';
import { cutTop } from '../ui/screens/cockpit-talk.js';
import { pictureRows } from '../ui/screens/picture-rows.js';

vi.mock('node:child_process', { spy: true });

const ESC = String.fromCharCode(27);
const TASK = '8';
const WORKER = 'w-8';
const at = Date.now();
const png = pngOf(4, 4, () => [0, 0, 255]).toString('base64');
/** The repo the stand attaches to: an event from another folder never reaches this repo's tree. */
const REPO = '/r/triage';

it('draws brand images once, redraws on focus, and removes hidden icons', () => {
  for (const protocol of ['kitty', 'iterm2'] as const) {
    const { s, term, painter } = stand({ caps: { ...TEST_CAPS, images: protocol }, size: { cols: 20, rows: 8 } });
    const line = (surface: 'base' | 'focus') => paintRow(row(surface, [iconCell('plain', 'codex', '⬢')]), { depth: 'truecolor', theme: 'clay' });
    const plan = vi.spyOn(s, 'plan').mockReturnValue([{ line: line('base'), hit: null }]);
    try {
      painter.paintNow();
      const imageWrites = () => term.written.filter((b) => b.includes(`${ESC}7`));
      expect(imageWrites()).toHaveLength(1);
      painter.paintNow();
      expect(imageWrites()).toHaveLength(1);
      plan.mockReturnValue([{ line: line('focus'), hit: null }]);
      painter.paintNow();
      // Kitty keeps placements over text; the inline protocol needs its pixels drawn again.
      expect(imageWrites()).toHaveLength(protocol === 'kitty' ? 1 : 2);
      plan.mockReturnValue([{ line: [{ text: 'covered' }], hit: null }]);
      painter.paintNow();
      expect(painter.frame().join('\n')).toContain('covered');
      if (protocol === 'kitty') expect(term.written.at(-1)).toContain(`${ESC}_Ga=d`);
    } finally {
      plan.mockRestore();
      painter.stop();
    }
  }
});

/** A worker on a pane, one read of a screenshot, and the picture that came back on it. */
const shotOn = (caps?: Stand['caps']): ReturnType<typeof mount> => {
  const m = mount({ board: [boardRow(Number(TASK) - 1, 'running')], ...(caps === undefined ? {} : { caps }) });
  emitted(
    m,
    { type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at, repo: REPO },
    { type: 'worker.tool', id: 'r1', taskId: TASK, workerId: WORKER, name: 'Read', input: { file_path: 'shot.png' }, parent: null, seq: 2, at: at + 1, repo: REPO },
    { type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'r1', tail: '', ok: true, lines: [], seq: 3, at: at + 2, repo: REPO },
    { type: 'worker.image', taskId: TASK, workerId: WORKER, id: 'r1', png, width: 640, height: 320, seq: 4, at: at + 2, repo: REPO },
  );
  // The worker's pane, opened by a click on its row: the Briefy tab no longer moves by itself (2026-09-25). Its crew row by
  // name — the board's row of it reads `· 8` too while its breathing mark is at that step (the alive design, 2026-10-23).
  clickOn(m, `triage · ${TASK}`);
  return m;
};

/** Where the painter put the last kitty picture, read off the bytes it wrote: its top-left cell, zero-based, and its box. */
const placedAt = (written: string): { readonly row: number; readonly col: number; readonly cols: number; readonly rows: number } => {
  const [, row = '0', col = '0', cols = '0', rows = '0'] = [...written.matchAll(/\u001b\[(\d+);(\d+)H\u001b_Ga=p,i=\d+,p=\d+,c=(\d+),r=(\d+)/gu)].at(-1) ?? [];
  return { row: Number(row) - 1, col: Number(col) - 1, cols: Number(cols), rows: Number(rows) };
};

describe('a picture in a pane', () => {
  it('is one line saying its size where the terminal draws none', () => {
    const m = shotOn();
    expect(m.frame().join('\n')).toContain('picture, 640×320: cannot be shown here');
    expect(m.term.written.join('')).not.toContain(`${ESC}_G`);
  });

  it('becomes a box the painter draws over once the terminal answers the kitty query', () => {
    const m = shotOn();
    const guard = everyFrame(m, ['repos', 'workers']);
    m.term.feed(`${ESC}_Gi=31;OK${ESC}\\`);
    const frame = m.frame().join('\n');
    expect(frame).not.toContain('not supported here');
    const out = m.term.written.join('');
    // Changed on purpose (2026-10-28, step 2 of "like hail"): the PNG is sent once under an id of its own, quietly, and
    // placed by that id at the row under the call — nothing was shown before it, so nothing is cleared.
    expect(out).toContain(`${ESC}_Gf=100,a=t,i=100,q=2,m=0;${png.slice(0, 8)}`);
    expect(out).toMatch(/\u001b_Ga=p,i=100,p=1,c=\d+,r=\d+,C=1,q=2\u001b\\/u);
    expect(out).not.toContain(`${ESC}_Ga=d,d=A${ESC}\\`);
    // The owner, 2026-10-27 22:37: a working pane's pictures flickered "like hail" — every frame cleared every placement
    // and sent each PNG again. A frame that moves no picture writes none.
    const before = m.term.written.length;
    m.term.feed('x');
    m.app.flush();
    const next = m.term.written.slice(before).join('');
    expect([next === '', next.includes(`${ESC}_G`)]).toEqual([false, false]);
    expect(guard.broken()).toEqual([]);
    m.app.quit();
  });

  it.each(['clay', 'paper'] as const)('grows on a click on any row it covers, opens in the system viewer from the row under it as the exact PNG, and shrinks on a second click, in %s', (theme) => {
    // The owner, 2026-10-28 10:55: "i should also be able to click the image and see it in preview". A picture carried
    // no hit, so a click on it did nothing. In both themes: a theme's repaint keeps the picture's hit (goal g188).
    const m = shotOn({ depth: 'truecolor' });
    if (theme === 'paper') emitted(m, { type: 'theme.changed', theme, seq: 5, at: at + 3, repo: '' });
    m.term.feed(`${ESC}_Gi=31;OK${ESC}\\`);
    m.app.flush();
    const box = placedAt(m.term.written.join(''));
    vi.stubEnv('BRIEFY_OPEN_PAGES', '');
    const run = vi.spyOn(processes, 'execFile').mockImplementation(() => new processes.ChildProcess());
    const viewer = (): readonly (readonly [string, readonly string[]])[] => run.mock.calls.flatMap(([command, args]) => (command === 'open' || command === 'xdg-open' ? [[command, [...(args ?? [])]] as const] : []));
    try {
      const last = box.row + box.rows - 1;
      expect(m.frame().join('\n')).not.toContain('open outside');
      click(m, box.col - 1, last);
      click(m, box.col + box.cols, last);
      expect(placedAt(m.term.written.join(''))).toEqual(box);
      click(m, box.col + Math.floor(box.cols / 2), last);
      const large = placedAt(m.term.written.join(''));
      expect([large.rows > box.rows, large.cols > box.cols]).toEqual([true, true]);
      expect(viewer()).toHaveLength(0);
      clickOn(m, 'open outside');
      const file = viewer()[0]?.[1].at(-1) ?? '';
      expect(viewer()).toEqual([process.platform === 'darwin' ? ['open', ['-a', 'Preview', file]] : ['xdg-open', [file]]]);
      expect(relative(paths.home, file)).toMatch(/^pictures\/[0-9a-f]{16}\.png$/u);
      expect(readFileSync(file)).toEqual(Buffer.from(png, 'base64'));
      expect(m.term.written.join('').includes(`${ESC}]11;#f4efe6`)).toBe(theme === 'paper');
      click(m, large.col + 1, large.row + 1);
      expect(placedAt(m.term.written.join(''))).toEqual(box);
      expect(viewer()).toHaveLength(1);
    } finally {
      run.mockRestore();
      vi.unstubAllEnvs();
      m.app.quit();
    }
  });

  it('uses the same bounded placements for the files preview, including measured sixel and late replies', () => {
    for (const protocol of ['kitty', 'iterm2', 'sixel'] as const) {
      for (const cols of [45, 40]) {
        const { s, term, painter } = stand({ caps: { ...TEST_CAPS, images: protocol }, size: { cols, rows: 8 } });
        s.setExtra((x) => ({ ...x, files: ['shot.png'], preview: { path: 'shot.png', bytes: 100, text: '', lines: 0, truncated: false, image: { width: 4, height: 4, base64: png } } }));
        s.patch({ focus: 'files', files: { query: '', index: 0, top: 0, from: 'input' } });
        painter.paintNow();
        if (protocol === 'sixel') {
          expect(term.written.join('')).not.toContain(`${ESC}Pq`);
          const before = term.written.length;
          painter.reply(`${ESC}[6;16;8t`);
          painter.paintNow();
          expect(term.written.slice(before)).toHaveLength(cols === 45 ? 1 : 0);
        }
        const bytes = term.written.filter((b) => b.includes(`${ESC}7`));
        expect(bytes, `${protocol} at ${String(cols)} columns`).toHaveLength(cols === 45 ? 1 : 0);
        if (cols === 45) {
          const heads = { kitty: `${ESC}_Ga=p,i=100,p=1,c=2,r=2,C=1,q=2`, iterm2: `${ESC}]1337;File=inline=1;width=2;height=2;`, sixel: `${ESC}Pq"1;1;4;4` };
          expect(bytes[0]).toContain(`${ESC}7${ESC}[3;42H${heads[protocol]}`);
          expect(bytes[0]?.endsWith(`${ESC}8`)).toBe(true);
          expect(bytes[0]?.split(`${ESC}_Ga=d,d=A${ESC}\\`)).toHaveLength(protocol === 'kitty' ? 2 : 1);
        }
        painter.stop();
      }
    }
  });

  it('checks every write between frames, including split controls and images replay cannot execute', async () => {
    const m = mount();
    const guard = everyFrame(m, ['repos', 'workers']);
    try {
      const bell = notify(m.term.write);
      bell.title('a title');
      bell.desktop('ready');
      bell.bell();
      m.term.write(`${ESC}]22;pointer\u0007${ESC}]9;4;3;\u0007${ESC}]11;#171411\u0007${ASK_IMAGES}`);
      const safe = pictureBytes('kitty', { png, cols: 2, rows: 2 }, { row: 2, column: 30, screen: m.term.size(), cell: null });
      // Save/restore and control-string payloads may span write boundaries.
      for (const byte of safe) m.term.write(byte);
      m.term.feed('a');
      m.app.flush();
      await Promise.resolve();
      expect(guard.broken()).toEqual([]);
      expect(guard.writes()).toBeGreaterThan(0);
      const dangerous = [
        `${ESC}]133;A\u0007`, `${ESC}]133;L${ESC}\\`, '\n', '\u000b', '\u000c', '\u0084', '\u0085', '\u008d',
        `${ESC}D`, `${ESC}E`, `${ESC}M`, `${ESC}[2S`, `${ESC}[T`, `${ESC}[L`, `${ESC}[3M`,
        `${ESC}_Ga=T,c=2,r=2;AAAA${ESC}\\`, `${ESC}_Ga=p,i=1${ESC}\\`, '\r', `${ESC}[1;1H`,
      ];
      for (const sequence of dangerous) {
        const before = guard.broken().filter((b) => b.includes('unsafe terminal output')).length;
        for (const byte of sequence) m.term.write(byte);
        expect(guard.broken().filter((b) => b.includes('unsafe terminal output'))).toHaveLength(before + 1);
        expect(guard.broken().at(-1)).toContain(JSON.stringify(sequence));
      }
    } finally {
      m.app.quit();
    }
  });

  it('reads the writes it checks as whole sequences across writes, and never a string payload as a control', () => {
    const seen: string[] = [];
    const see = (sequence: string): void => { seen.push(sequence); };
    const split = splitter();
    split(`${ESC}]133;`, see);
    expect(seen).toEqual([]);
    split(`A${ESC}`, see);
    expect(seen).toEqual([]);
    split(`\\\n${ESC}[2`, see);
    expect(seen).toEqual([`${ESC}]133;A${ESC}\\`, '\n']);
    split(`S${ESC}_Ga=T,C=1;AAAA${ESC}\\Z`, see);
    expect(seen).toEqual([`${ESC}]133;A${ESC}\\`, '\n', `${ESC}[2S`, `${ESC}_Ga=T,C=1;AAAA${ESC}\\`, 'Z']);
    seen.length = 0;
    const large = `${ESC}_Ga=T;${'A'.repeat(70_000)}`;
    split(large, see);
    split(`${ESC}\\`, see);
    expect(seen).toEqual([`${large}${ESC}\\`]);
  });
});

describe('a picture in the chat', () => {
  const REPLY = { usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 };
  /** A line typed with a picture, and a call of its turn that gave another back. */
  const chatWith = (images: 'kitty' | 'iterm2' | 'sixel' | 'none') => {
    const m = mount({ caps: { ...TEST_CAPS, images } });
    emitted(
      m,
      // The daemon has the picture ready before it says the line began.
      { type: 'turn.picture', turnId: 't1', since: at - 1, id: 'one-t1-0', png, width: 640, height: 320, seq: 1, at, repo: '' },
      { type: 'turn.started', kind: 'chat', turnId: 't1', input: '@shot.png what is this', seq: 2, at, repo: '' },
      { type: 'turn.done', turnId: 't1', ...REPLY, seq: 3, at, repo: '' },
    );
    return m;
  };
  const placedIn = (m: ReturnType<typeof mount>) => placedAt(m.term.written.join(''));

  it('is drawn under the line it was sent with, grows and shrinks on a click, and opens outside from the grown one', () => {
    const m = chatWith('kitty');
    const small = placedIn(m);
    const said = m.frame().findIndex((line) => line.includes('what is this'));
    expect([said >= 0, small.row > said, small.row - said <= 2]).toEqual([true, true, true]);
    click(m, small.col + 1, small.row + 1);
    const large = placedIn(m);
    expect(large.rows).toBeGreaterThan(small.rows);
    expect(m.frame().join('\n')).toContain('open outside');
    click(m, large.col + 1, large.row + 1);
    expect(placedIn(m)).toMatchObject({ cols: small.cols, rows: small.rows });
    expect(m.frame().join('\n')).not.toContain('open outside');
    m.app.quit();
  });

  it('stays through the daemon’s beats, and after a restart keeps to the line of its own life', () => {
    const m = chatWith('kitty');
    const small = placedIn(m);
    click(m, small.col + 1, small.row + 1);
    const placings = (): number => [...m.term.written.join('').matchAll(/_Ga=p,/gu)].length;
    const later = at + 700_000;
    emitted(m, { type: 'daemon.up', since: at - 1, seq: 4, at: at + 600_000, repo: '' });
    expect(m.frame().join('\n')).toContain('open outside');
    // The new daemon numbers from t1 again: its line has no picture until one comes, and that one starts small.
    const before = placings();
    emitted(
      m,
      { type: 'daemon.up', since: later, seq: 5, at: later, repo: '' },
      { type: 'turn.started', kind: 'chat', turnId: 't1', input: 'a new day', seq: 6, at: later + 1, repo: '' },
      { type: 'turn.done', turnId: 't1', ...REPLY, seq: 7, at: later + 2, repo: '' },
    );
    const rowOf = (text: string): number => m.frame().findIndex((line) => line.includes(text));
    expect(placings()).toBeGreaterThan(before);
    expect(rowOf('open outside')).toBeLessThan(rowOf('a new day'));
    emitted(m, { type: 'turn.picture', turnId: 't1', since: later, id: 'two-t1-0', png, width: 640, height: 320, seq: 8, at: later + 3, repo: '' });
    expect(placedIn(m)).toMatchObject({ cols: small.cols, rows: small.rows });
    expect(placedIn(m).row).toBeGreaterThan(rowOf('a new day'));
    emitted(m, { type: 'chat.cleared', seq: 9, at: later + 4, repo: '' }, { type: 'turn.started', kind: 'chat', turnId: 't1', input: 'after a clear', seq: 10, at: later + 5, repo: '' });
    // The first life's picture is not left to stand under the line that has its number now.
    expect([rowOf('after a clear') >= 0, rowOf('open outside')]).toEqual([true, -1]);
    m.app.quit();
  });

  /** A turn of `n` calls named `name`, each answered, each with a picture of its own. */
  const callsWith = (name: string, input: unknown, n: number) => {
    const m = mount({ caps: { ...TEST_CAPS, images: 'kitty' } });
    emitted(m, { type: 'turn.started', kind: 'chat', turnId: 't1', input: 'how does it look', seq: 1, at, repo: '' });
    for (let i = 0; i < n; i += 1) {
      const callId = `c${String(i)}`, seq = 2 + 3 * i;
      emitted(
        m,
        { type: 'tool.called', turnId: 't1', callId, name, input, seq, at, repo: '' },
        { type: 'tool.result', turnId: 't1', callId, name, output: '[image · 640×320]', ms: 1, seq: seq + 1, at, repo: '' },
        { type: 'turn.picture', turnId: 't1', callId, since: at - 1, id: `one-t1-${callId}-0`, png, width: 640, height: 320, seq: seq + 2, at, repo: '' },
      );
    }
    return m;
  };

  it('a tool gave back is drawn under its call, not under your line, and grows on a click', () => {
    const m = callsWith('mcp__playwright__browser_take_screenshot', {}, 1);
    const small = placedIn(m), rowOf = (text: string): number => m.frame().findIndex((line) => line.includes(text));
    expect(rowOf('[image · 640×320]')).toBeGreaterThan(rowOf('how does it look'));
    expect(small.row).toBeGreaterThan(rowOf('[image · 640×320]'));
    click(m, small.col + 1, small.row + 1);
    expect(placedIn(m).rows).toBeGreaterThan(small.rows);
    m.app.quit();
  });

  it('of each look-up in a run is drawn under the run’s one line', () => {
    const m = callsWith('read_file', { path: 'shot.png' }, 2);
    const placed = [...m.term.written.join('').matchAll(/_Ga=p,i=\d+,p=(\d+)/gu)].map((p) => p[1]);
    expect(new Set(placed).size).toBe(2);
    m.app.quit();
  });

  it('says why where the daemon had none to give, with the size it knew', () => {
    const m = mount({ caps: { ...TEST_CAPS, images: 'kitty' } });
    emitted(
      m,
      { type: 'turn.started', kind: 'chat', turnId: 't1', input: 'two of them', seq: 1, at, repo: '' },
      { type: 'turn.picture', turnId: 't1', since: at - 1, id: 'a', undrawn: 'a JPEG is drawn on macOS only', seq: 2, at, repo: '' },
      { type: 'turn.picture', turnId: 't1', since: at - 1, id: 'b', width: 90, height: 60, undrawn: 'too heavy to draw here', seq: 3, at, repo: '' },
    );
    expect(m.frame().join('\n')).toMatch(/picture: a JPEG is drawn on macOS only[^]*picture, 90×60: too heavy to draw here/u);
    m.app.quit();
  });

  it('keeps what is left of a picture the oldest shown row falls inside', () => {
    const [first, ...rest] = pictureRows({ png, width: 640, height: 320 }, { to: 80, images: 'kitty', fold: { id: 'x', open: false } });
    if (first?.picture === undefined) throw new Error('no picture was placed');
    const { rows } = first.picture;
    const cut = cutTop([row('base', []), first, ...rest, row('base', [])], 4);
    expect(cut).toHaveLength(rows + 2 - 4);
    expect(cut[0]?.picture).toMatchObject({ rows: rows - 3, cut: { y: Math.round((3 * 320) / rows) } });
    expect(cutTop([first, ...rest, row('base', [])], rows)[0]?.picture).toBeUndefined();
  });

  it('is one line with its size where the terminal draws none', () => {
    const m = chatWith('none');
    expect(m.frame().join('\n')).toContain('picture, 640×320: cannot be shown here');
    m.app.quit();
  });

  it('keeps the size of what is in view as the chat scrolls it past an edge', () => {
    const m = chatWith('kitty');
    const small = placedIn(m);
    for (let n = 0; n < 60 && !m.term.written.join('').includes(',y='); n += 1) emitted(m, { type: 'turn.started', kind: 'chat', turnId: `n${String(n)}`, input: `line ${String(n)}`, seq: 10 + 2 * n, at, repo: '' }, { type: 'turn.done', turnId: `n${String(n)}`, ...REPLY, seq: 11 + 2 * n, at, repo: '' });
    const [, y = '0', h = '0', cols = '0', rows = '0'] = /_Ga=p,i=\d+,p=\d+,y=(\d+),h=(\d+),c=(\d+),r=(\d+)/u.exec(m.term.written.join('')) ?? [];
    expect(Number(cols)).toBe(small.cols);
    expect(Number(rows)).toBeLessThan(small.rows);
    // The rows left are the picture's last ones, each as many pixels tall as before.
    expect(Number(y) + Number(h)).toBe(320);
    expect(Math.abs(Number(h) / Number(rows) - 320 / small.rows)).toBeLessThanOrEqual(1);
    m.app.quit();
  });

  it.each(['iterm2', 'sixel'] as const)('writes the cells a picture left again on %s, so none of it stays behind', (protocol) => {
    const { s, term, painter } = stand({ caps: { ...TEST_CAPS, images: protocol }, size: { cols: 12, rows: 6 } });
    const blank = { line: paintRow(row('base', []), { depth: 'truecolor', theme: 'clay' }), hit: null };
    const shown = { ...blank, picture: { png, cols: 2, rows: 2, column: 3 } };
    const plan = vi.spyOn(s, 'plan').mockReturnValue([shown, blank, blank, blank, blank, blank]);
    try {
      painter.reply(`${ESC}[6;16;8t`);
      painter.paintNow();
      const before = term.written.length;
      plan.mockReturnValue([blank, blank, blank, shown, blank, blank]);
      painter.paintNow();
      const out = term.written.slice(before).join('');
      const text = out.slice(0, out.indexOf(`${ESC}7`));
      // Rows one and two held it; both are written before it is drawn on row four.
      expect(text).toMatch(/\u001b\[1;\d+H/u);
      expect(text).toMatch(/\u001b\[2;\d+H/u);
      expect(out).toContain(`${ESC}7${ESC}[4;4H`);
    } finally {
      plan.mockRestore();
      painter.stop();
    }
  });
});

describe("a picture a worker's own program draws in its terminal", () => {
  /** A worker's real terminal that drew a picture, shown in its attached pane on a terminal drawing `images`. */
  const drawnIn = (images: 'kitty' | 'none') => {
    const id = '72';
    const { s, painter, term } = pointerStand({ size: { cols: 120, rows: 40 }, caps: { ...TEST_CAPS, images } });
    for (const e of taskStarted({ taskId: id, workerId: 'w72', repo: '/demo', brief: 'draw a chart' })) s.event(e);
    s.patch({ selected: id, cockpit: selectedIn(s.state().ui.cockpit, id), attached: id });
    const vt = createTerminal({ cols: 60, rows: 8 });
    vt.write(`chart:${ESC}]1337;File=inline=1;width=4;height=2:${png}\u0007after\r\nnext`);
    s.setExtra((x) => ({ ...x, screens: { [id]: screenResult.parse(screenView(vt)) } }));
    painter.paintNow();
    return { frame: painter.frame().join('\n'), out: term.written.join('') };
  };

  it("is drawn again by the painter at its cell, the program's bytes never passed on", () => {
    const { frame, out } = drawnIn('kitty');
    expect(out).toContain(`${ESC}_Gf=100,a=t`);
    expect(placedAt(out)).toMatchObject({ cols: 4, rows: 2 });
    expect(out).not.toContain('1337;File=');
    // Its box is the 4×2 cells after `chart:`; the program's next text starts beside its last row.
    expect(frame).toMatch(/│chart: +│[^\n]*\n[^\n]*│ {10}after/u);
  });

  it('is one line with its size where the terminal draws none', () => {
    expect(drawnIn('none').frame).toContain('chart:picture, 4×4: cannot be shown here');
  });
});
