import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { keyContext } from '../../evals/kit.js';
import type { ChatModelRow } from '../../core/rpc.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import { escapeKey } from '../keymap-escape.js';
import { cellsWide } from '../paint/lay.js';
import type { FrameInput } from './frame.js';
import { chatRows } from './usage-chat.js';
import { usageModal } from './usage-card.js';

const WIDTH = 72;
const WIDE = 84;
const NARROW = 40;
const LEAST = 28;
const row = (o: Partial<ChatModelRow>): ChatModelRow => ({ path: 'api:a', model: 'api:a', mine: true, calls: 1, untold: 0, sent: 12_000, cached: 240_000, output: 3_000, costUsd: 0, ...o });
const front = (id: string, quota: 'plan' | 'api' | 'local', priced = true) => ({ id, model: id, mark: '', short: `Model ${id}`, quota, priced, selected: false });
const page = (rows: readonly ChatModelRow[] | null): FrameInput => {
  const f = wideFrame(), fronts = { chosen: true, roles: [], fronts: [front('api:a', 'api'), front('api:free', 'api', false), front('plan:b', 'plan'), front('local:c', 'local')] };
  return { ...f, fronts, extra: { ...f.extra, chat: { rows: rows === null ? null : [...rows], newest: null } }, ui: { ...f.ui, usage: { taskId: null, page: 'chat' } } };
};
const read = (f: FrameInput, width = WIDTH): readonly string[] => chatRows(f, width).map((r) => r.map((c) => c.text).join('').trim().replace(/ {2,}/gu, ' | '));
const SUBS = 'Sub-agents count under the model that started them.';

describe('this chat by model', () => {
  it('gives each model its tokens and its cost, and Briefy’s own calls one row after them', () => {
    const rows = [row({ costUsd: 1.2 }), row({ path: 'plan:b', model: 'plan:b' }), row({ path: 'local:c', model: 'local:c' }), row({ mine: false, sent: 1_000, costUsd: 0.1 }), row({ mine: false, path: 'plan:b', sent: 1_000 })];
    expect(read(page(rows))).toEqual([
      'This chat | in | cached | out | cost',
      'Model api:a | 12k | 240k | 3k | $1.20',
      'Model plan:b | 12k | 240k | 3k | on your plan',
      'Model local:c | 12k | 240k | 3k | no charge',
      'Briefy’s own calls | 2k | 480k | 6k | $0.10',
      SUBS,
    ].map((line) => line.replace(/\b(\d+)k/gu, (_, n: string) => (Number(n) < 10 ? `${n}.0k` : `${n}k`))));
  });

  it('says what was not reported, and never a nought for it', () => {
    const silent = row({ path: 'acp:x', model: '', untold: 2, sent: 0, cached: 0, output: 0 });
    expect(read(page([silent, row({ path: 'api:free', cached: null })]), WIDE)).toEqual([
      expect.stringContaining('This chat'), 'acp:x | not reported | not reported | not reported | not reported', expect.stringMatching(/not reported .*not priced/u), SUBS, 'Calls that did not report all their tokens: 2.',
    ]);
  });

  it('names a model beside the chat’s own on the same path by its own name', () => {
    expect(read(page([row({}), row({ model: 'helper' })])).slice(1, 3)).toEqual([expect.stringMatching(/^Model api:a /u), expect.stringMatching(/^helper /u)]);
  });

  it('says when only the newest calls are counted, and how to count every one', () => {
    const f = page([row({})]), some = { ...f, extra: { ...f.extra, chat: { rows: [row({})], newest: 2000 } } };
    expect(read(some)).toContain('Only the newest 2,000 calls. Press a to count all.');
    const all = { taskId: null, page: 'chat', all: true } as const;
    expect(routeKey(keyContext({ ui: f.ui, input: 'a' }))).toEqual([{ type: 'patch', patch: { usage: all, modalScroll: 0 } }]);
    expect(read({ ...f, ui: { ...f.ui, usage: all } }).join(' ')).toContain('Every call is counted');
    expect(read(f).join(' ')).not.toMatch(/newest|Every call/u);
  });

  it('has words for a chat with nothing used, a folder with no repository and a ledger that did not answer', () => {
    const f = page([]), chat = null;
    expect(read(f)).toEqual(['This chat', 'Nothing used yet']);
    expect(read(page(null)).join(' ')).toContain('no git repository');
    expect(read({ ...f, extra: { ...f.extra, chat } })).toEqual(['This chat', 'not reported']);
  });

  it('cuts no number in a narrow pane', () => {
    const f = page([row({ costUsd: 1.2 }), row({ path: 'plan:b' })]);
    for (const width of [WIDE, WIDTH, NARROW, LEAST]) {
      expect(chatRows(f, width).every((r) => cellsWide(r) <= width), String(width)).toBe(true);
      expect(read(f, width).join(' '), String(width)).toContain('on your plan');
    }
  });

  it('opens on m, and goes back to the card on m or Esc', () => {
    const { ui } = page([]), back = [{ type: 'patch', patch: { usage: { taskId: null }, modalScroll: 0 } }];
    expect(routeKey(keyContext({ ui: { ...ui, usage: { taskId: null } }, input: 'm' }))).toEqual([{ type: 'patch', patch: { usage: { taskId: null, page: 'chat' }, modalScroll: 0 } }]);
    expect(routeKey(keyContext({ ui, input: 'm' }))).toEqual(back);
    expect(escapeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toEqual(back);
    expect(usageModal(page([]), { dock: WIDTH })?.keys?.map((k) => k.word)).toEqual(['scroll', 'back']);
  });
});
