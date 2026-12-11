// `+`'s glass capsule on the real client loop (the owner's design, 2026-10-13, `new-task-capsule-ui.md`): a task started
// from it runs the very command the old box ran — by keys and by the pointer — the box holds workers and nothing else,
// Briefy with no key gives the chip to an agent until one is saved, and the panel grows out of the bar on the clock.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import type { FrontListResult } from '../core/rpc.js';
import { KEYS } from '../providers/keys.js';
import { frontList } from '../evals/frame-fixture.js';
import { advance, inFlight, SETTLED, targetsOf, turned } from './motion.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { emptyTree } from '../ui/tree.js';
import { click, clickOn, mount, settle, type Mounted } from './drive-fixture.js';
import { until } from './loop-fixture.js';

const CLIS = [
  { id: 'kimi', name: 'Kimi Code', mark: '✳', warm: true, models: [{ model: 'kimi-k3', efforts: ['low', 'medium', 'high'] }] },
  { id: 'codex', name: 'Codex', mark: '⬢', models: [] },
  { id: 'gemini', name: 'Gemini', mark: '◇', login: 'key', models: [] },
];
const SPEC = KEYS[0];
if (SPEC === undefined) throw new Error('a provider offers a key');
const KEY = { vendor: SPEC.vendor, name: SPEC.name, source: 'sealed' as const };
const KEYED: FrontListResult = { ...frontList(), keys: [{ ...KEY, state: 'on' }] };
const NO_KEY: FrontListResult = { ...frontList(), keys: [{ ...KEY, state: 'none', source: '' }] };
const DOWN = '\u001b[B';
const RIGHT = '\u001b[C';
const ESC = '\u001b';

const text = (m: Mounted): string => m.frame().join('\n');
/** `+` pressed on the strip, and the CLIs the daemon lists in. */
const plus = async (m: Mounted): Promise<void> => {
  await settle();
  const strip = m.frame()[0] ?? '';
  click(m, strip.indexOf('+', strip.indexOf('│')), 0);
  await until(() => text(m).includes('⌄'));
  await settle();
};
/** `+` opened on a keyed daemon, `fix the login` typed. */
const drafted = async (): Promise<Mounted> => {
  const m = stand();
  await plus(m);
  m.term.feed('fix the login');
  return m;
};
const room = (m: Mounted): unknown => m.fake.asked.find((a) => a.method === 'task.room')?.params;
const submittedRoom = async (m: Mounted): Promise<unknown> => {
  m.term.feed('\r');
  await until(() => room(m) !== undefined);
  return room(m);
};
const stand = (o: { readonly fronts?: FrontListResult; readonly front?: () => FrontListResult } = {}): Mounted =>
  mount({ fronts: o.fronts ?? KEYED, answer: (method) => (method === 'room.clis' ? CLIS : method === 'front.list' ? (o.front?.() ?? o.fronts ?? KEYED) : method === 'task.room' ? { taskId: '90', signIn: '', mark: '✳' } : null) });

describe('the capsule starts what the old box started', () => {
  it('edits in the middle, keeps the caret across a worker change and sends the full paste', async () => {
    const m = await drafted();
    const pasted = `first line\n  ${'context '.repeat(140)}\nlast line`;
    try {
      m.term.feed('\u001b[H');
      m.term.feed('please ');
      m.term.feed('\t');
      m.term.feed('2');
      m.term.feed('now ');
      expect(text(m)).toContain('please now fix the login');
      m.term.feed('\u001b[F');
      m.term.feed(`\u001b[200~ ${pasted}\u001b[201~`);
      expect(text(m)).toContain('Pasted text #1');
      expect(await submittedRoom(m)).toMatchObject({ cli: 'kimi', prompt: `please now fix the login ${pasted}` });
    } finally { m.app.quit(); }
  });

  it('Briefy by the keys: the line is filed as a task', async () => {
    const m = stand();
    try {
      await plus(m);
      m.term.feed('fix the login redirect loop');
      m.term.feed('\r');
      expect(m.fake.asked.find((a) => a.method === 'turn.run')?.params).toMatchObject({ input: 'fix the login redirect loop', kind: 'task' });
    } finally { m.app.quit(); }
  });

  it('an agent by the keys: ⇥, its pin, a model and an effort on the status line, ↵ — the same room ask', async () => {
    const m = await drafted();
    try {
      m.term.feed('\t');
      expect(text(m)).toContain('⌕');
      m.term.feed('2');
      expect(text(m)).toContain('✳ Kimi Code ⌄  fix the login');
      m.term.feed(`${DOWN}${RIGHT}${DOWN}${RIGHT}${RIGHT}${RIGHT}`);
      expect(text(m)).toContain('‹ kimi-k3 › · ‹ high ›');
      expect(await submittedRoom(m)).toEqual({ cli: 'kimi', prompt: 'fix the login', model: 'kimi-k3', effort: 'high', hands: true });
    } finally { m.app.quit(); }
  });

  it('an agent by the pointer: the chip, its row, then ↵ — the same room ask', async () => {
    const m = await drafted();
    try {
      clickOn(m, 'Briefy ⌄');
      expect(text(m)).toContain('⌕');
      const rows = m.frame();
      const at = rows.findIndex((row) => row.includes('⬢ Codex') && row.includes('ready'));
      click(m, rows[at]?.indexOf('⬢ Codex') ?? 0, at);
      expect(text(m)).toContain('⬢ Codex ⌄  fix the login');
      clickOn(m, '↵');
      await until(() => room(m) !== undefined);
      expect(room(m)).toEqual({ cli: 'codex', prompt: 'fix the login', hands: true });
    } finally { m.app.quit(); }
  });
});

describe('the capsule holds workers, and nothing else', () => {
  it('lists no setting and no key row — every CLI is reachable by pin, arrows or search', async () => {
    const m = stand({ fronts: { ...KEYED, keys: [{ ...KEY, state: 'on' }, { vendor: 'openai', name: 'OpenAI API key', state: 'none', source: '' }] } });
    try {
      await plus(m);
      m.term.feed('\t');
      const panel = text(m);
      expect([panel.includes('Worker model'), panel.includes('OpenAI API key'), panel.includes('1 ◆ Briefy'), panel.includes('◇ Gemini'), panel.includes('⋯')]).toEqual([false, false, true, true, false]);
      m.term.feed('gem');
      expect(text(m)).toContain('❯   ◇ Gemini');
      m.term.feed('\r');
      expect(text(m)).toContain('◇ Gemini ⌄  ');
      // A lone Esc is read once the terminal has had its moment to finish a sequence (`loop.ts ESCAPE_MS`).
      m.term.feed(`\t${ESC}`);
      await settle();
      expect(text(m)).toContain('◇ Gemini ⌄  ');
      m.term.feed(ESC);
      await settle();
      expect(text(m)).not.toContain('◇ Gemini ⌄');
    } finally { m.app.quit(); }
  });

  // 2026-11-27: with own calls on the daemon says whether a filed task has a worker (`front.list tasks`); the box read
  // only keys, and told a machine whose installed CLI runs every task that Briefy "needs a key".
  it('with no key and a worker that can run, starts on Briefy and asks for no key', async () => {
    const fronts: FrontListResult = { ...NO_KEY, tasks: true };
    const m = stand({ fronts, front: () => fronts });
    try {
      await plus(m);
      expect(text(m)).toContain('◆ Briefy ⌄  ');
      m.term.feed('\t');
      expect(text(m)).toMatch(/◆ Briefy +does it for you/u);
      expect(text(m)).not.toMatch(/◆ Briefy +does it for you · needs a key ›/u);
    } finally { m.app.quit(); }
  });

  it('with no key, starts on the first agent that runs, and goes back to Briefy once a key is saved', async () => {
    let fronts = NO_KEY;
    const m = stand({ fronts: NO_KEY, front: () => fronts });
    try {
      await plus(m);
      expect(text(m)).toContain('✳ Kimi Code ⌄  ');
      m.term.feed('\t');
      expect(text(m)).toMatch(/◆ Briefy +does it for you · needs a key ›/u);
      m.term.feed(ESC);
      fronts = KEYED;
      m.fake.emit(asStamped({ type: 'models.discovered', models: 2, asked: 'now' }, { seq: 9 }));
      await until(() => text(m).includes('◆ Briefy ⌄  '));
    } finally { m.app.quit(); }
  });
});

describe('the panel moves like glass', () => {
  // The owner, 2026-10-13: "the animation is damn slow" — seven frames, counted, took over a second on a loaded machine.
  it('grows out of the bar in 150 ms by the clock — a late frame skips ahead — and shrinks back the same way', () => {
    const open = targetsOf(emptyTree(), { overlay: false, windowTokens: 1, lines: [], panel: true });
    const shut = { ...open, panel: false };
    const start = 1000;
    let m = { ...SETTLED, overlay: 0 };
    expect(inFlight(m, shut)).toBe(false);
    m = turned(m, open, start);
    expect(m.capsule).toEqual({ open: true, grow: 0, at: start });
    // On time, a frame each 33 ms: five frames.
    let now = start;
    const seen: number[] = [];
    for (let i = 0; i < 10 && inFlight(m, open); i += 1) {
      now += FRAME_MS;
      m = advance(m, open, now);
      seen.push(m.capsule.grow);
    }
    expect(seen.map((x) => Math.round(x * 100))).toEqual([22, 44, 66, 88, 100]);
    // A frame drawn 200 ms late lands it whole.
    m = advance(turned(m, shut, now), shut, now + 200);
    expect(m.capsule).toEqual({ open: false, grow: 1, at: now + 200 });
    expect(inFlight(m, shut)).toBe(false);
  });
});
