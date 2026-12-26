// The status line's parts (P2): what the bar says in each state, and where every number on it comes from. The
// row it feeds was a key table — `^A ? keys  ^A a attach #60` — which said three chords and nothing about the
// work; these are the facts that replaced them.
import { OWN_CLI_CHAT } from '../providers/index.js';
import { asYouWord } from '../providers/two-sessions.js';
import { describe, expect, it } from 'vitest';
import { BUSY, GONE, statusOf, statusSaid, type StatusInput, type StatusLine } from './status.js';
import { emptyTree, reduceTree, type Tree, type WorkerNode } from './tree.js';
import { initial, reduce } from './state.js';
import type { LiveInput } from './screens/live.js';
import { actionBar } from './screens/cockpit-bar.js';
import { dockFieldOf } from './screens/cockpit-live.js';
import { keyContext } from '../evals/kit.js';

/** A running worker's subject past its head: its span, what it burns, and the span as its running clock. */
const RUNNING = { branch: '', duration: '2m10s', next: '5.4k tokens', clock: { ink: 't3', text: '2m10s' } };

const WINDOW = 200_000;
const MINUTE = 60_000;

const worker = (over: Partial<WorkerNode> = {}): WorkerNode => ({
  workerId: 'w1',
  adapter: 'stream',
  taskId: '61',
  state: 'working',
  startedAt: 0,
  lastAt: 0,
  tokens: { input: 4000, output: 1400, cacheRead: 0 },
  contextTokens: 68_000,
  window: WINDOW,
  burn: [],
  costUsd: 0.12,
  lastTool: '',
  model: 'haiku-4-5',
  reason: '',
  light: false,
  now: '',
  subagents: {},
  running: 0,
  held: '',
  ...over,
});

/** One task with one worker on it. `startedAt` is a real stamp — zero means "has not started", which is
 *  what `spanOf` reads it as and what the strip above the composer has always read it as. */
const treeOf = (over: Partial<WorkerNode> = {}, task: Partial<Tree['tasks'][string]> = {}): Tree => {
  const base = emptyTree();
  return {
    ...base,
    order: ['61'],
    tasks: { 61: { taskId: '61', brief: 'a task', state: 'running', workers: ['w1'], summary: '', startedAt: MINUTE, endedAt: null, loaded: '', goal: '', lastAction: '', branch: '', reviewOf: null, mode: '', paused: { open: 0, since: null, ms: 0 }, dismissed: false, stage: 'worker', checks: [], costUsd: 0.12, estimateUsd: 0, room: false, name: '', headAt: 0, landsOn: '', inQueue: 0, inHand: false, ...task } },
    workers: { w1: worker(over) },
  };
};

const liveOf = (tree: Tree, waiting: readonly string[] = [], stopping: readonly string[] = []): LiveInput => ({ tree, waiting: new Set(waiting), stopping: new Set(stopping), now: 3 * MINUTE + 10_000, selected: null, repo: 'p-map', adapters: ['stream'] });

const inputOf = (over: Partial<StatusInput> = {}): StatusInput => ({
  profile: 'auto-edits',
  live: liveOf(treeOf()),
  screen: initial('plan-a:model-a'),
  fronts: null,
  branch: 'main',
  subject: '61',
  attached: false,
  gone: false,
  ...over,
});

describe('the line being typed, said on the bar', () => {
  it('says a `!` line runs as you', () => {
    expect(statusOf(inputOf({ shell: true })).hint.text).toBe('! shell · runs on this machine, as you');
  });
});

describe('the dial', () => {
  // Slice 6a (design #286): the fact, not the key — `shift+tab` is the `?` overlay's.
  // Changed on purpose (the design, 2026-10-22): the key that turns the dial is said beside it, as the reference CLIs'
  // footers say it — only where it is Briefy's (a terminal you hold has no dial, below).
  it('leads with the dial mark, its word and the key that turns it', () => {
    const s = statusOf(inputOf({ profile: 'auto-edits' }));
    expect(s.dial).toEqual({ mark: '▸', word: 'auto-edits', key: 'shift+tab' });
    expect(statusOf(inputOf({ profile: 'full-auto' })).dial?.word).toBe('full-auto');
    // 2026-10-28: `▸▸ full-auto` read for hours while shadow held every finished goal for a /merge. In shadow the mark
    // is the one that says you merge, and the word says full-auto is not on.
    expect(statusOf(inputOf({ profile: 'full-auto', shadowed: true })).dial).toEqual({ mark: '▸', word: 'full-auto · not on', key: 'shift+tab' });
    expect(statusOf(inputOf({ profile: 'auto-edits', shadowed: true })).dial?.word).toBe('auto-edits');
  });

  it('says on every dial where the chat’s newest turn ran as you: the CLI checks on full-auto, never where that is not on', () => {
    const word = (launch: 'yours' | 'sandbox', over: Parameters<typeof inputOf>[0]): string | undefined => { const input = inputOf(over); return statusOf({ ...input, screen: { ...input.screen, launch } }).dial?.word; };
    expect([word('yours', { profile: 'full-auto' }), word('sandbox', { profile: 'full-auto' }), word('yours', { profile: 'full-auto', shadowed: true })])
      .toEqual([asYouWord('full-auto'), 'full-auto', 'full-auto · not on']);
    expect((['manual', 'auto-edits'] as const).flatMap((profile) => [word('yours', { profile }), word('sandbox', { profile })])).toEqual(['manual · runs as you', 'manual', 'auto-edits · runs as you', 'auto-edits']);
  });

  it.each([OWN_CLI_CHAT, 'acp:an-agent', 'acp:an-agent:a-model'])('says of %s, whose calls come to Briefy, that the turn runs as you and not that the CLI checks', (candidate) => {
    const input = inputOf({ profile: 'full-auto' });
    expect(statusOf({ ...input, screen: { ...input.screen, candidate, launch: 'yours' } }).dial?.word).toBe('full-auto · runs as you');
  });

  it('says the position the session reads where the dial was not last set at this machine, and the dial itself for every other turn', () => {
    const drawn = (launch: 'yours' | 'sandbox', over: Parameters<typeof inputOf>[0]): readonly unknown[] => { const input = inputOf({ elsewhere: true, ...over }), { dial } = statusOf({ ...input, screen: { ...input.screen, launch } }); return [dial?.mark, dial?.word]; };
    expect([drawn('yours', { profile: 'full-auto' }), drawn('yours', { profile: 'full-auto', shadowed: true }), drawn('yours', { profile: 'plan' }), drawn('sandbox', { profile: 'full-auto' })])
      .toEqual([['⏸', asYouWord('manual')], ['⏸', asYouWord('manual')], ['◇', asYouWord('plan')], ['▸▸', 'full-auto']]);
  });

  it('is not on the bar while you hold a terminal\'s keys: its CLI has its own modes, and shift+tab is its key (2026-10-01)', () => {
    const s = statusOf(inputOf({ attached: true, held: true }));
    expect(s.dial).toBeUndefined();
    // In the dial's place, the key that gives the keys back (the owner, 2026-11-28).
    expect(s.hint).toEqual({ item: 'leave', text: 'ctrl+q to Briefy', short: 'ctrl+q', last: true });
  });
});

describe('the selected worker’s state, and the fact after it', () => {
  it('running: the state, how long it has been in it, and what it is burning', () => {
    // The duration is also its running clock, drawn again between frames where motion is on (the alive design, 2026-10-23).
    expect(statusOf(inputOf()).subject).toEqual({ head: '#61 working', ...RUNNING });
  });

  it('a room says its own reading — your turn at rest, needs you at a question — and no token count (2026-09-30)', () => {
    const room = (lastAction: string): StatusInput => inputOf({ live: liveOf(treeOf({}, { room: true, lastAction })) });
    expect(statusOf(room('idle · your turn · checks ✓')).subject.head).toBe('#61 your turn');
    expect(statusOf(room('needs you · allow Bash rm -rf dist?')).subject.head).toBe('#61 needs you');
    expect(statusOf(room('working · Bash npm test')).subject).toMatchObject({ head: '#61 working', next: '' });
  });

  it('running with no turn booked yet says no token count: `0k tokens` stood beside a context of 22k (2026-11-27)', () => {
    expect(statusOf(inputOf({ live: liveOf(treeOf({ tokens: { input: 0, output: 0, cacheRead: 0 } })) })).subject).toMatchObject({ head: '#61 working', next: '' });
  });

  it('a room whose CLI closed says closed — no clock, and no key prose (2026-10-01, slice 6a)', () => {
    const room = (lastAction: string): StatusInput => inputOf({ live: liveOf(treeOf({}, { room: true, lastAction })) });
    expect(statusOf(room('closed · its CLI was closed — ^A a opens it again on its session')).subject).toEqual({ head: '#61 closed', branch: '', duration: '', next: '' });
    expect(statusOf(room('closed · failed to resume: exit 3 — ^A a tries again')).subject.head).toBe('#61 closed');
  });

  it('a card pending: `waiting on you`, and no key prose after it (slice 6a)', () => {
    // The tree still says `working` while the worker sits on a question — `live.waiting` is the one reading of
    // "which rows are blocked on you", and the sidebar draws from the same set.
    const s = statusOf(inputOf({ live: liveOf(treeOf(), ['61']) }));
    expect(s.subject).toEqual({ head: '#61 waiting on you', branch: '', duration: '', next: '' });
  });

  it('a card pending on a parked worker: `waiting on you · parked`; and `resuming` on its clock once answered (P15)', () => {
    expect(statusOf(inputOf({ live: liveOf(treeOf({ held: 'parked' }), ['61']) })).subject).toEqual({ head: '#61 waiting on you · parked', branch: '', duration: '', next: '' });
    expect(statusOf(inputOf({ live: liveOf(treeOf({ held: 'resuming' })) })).subject).toEqual({ head: '#61 resuming', ...RUNNING });
  });

  it('finished: the state is the fact — its keys are the `?` overlay\'s (slice 6a)', () => {
    const done = treeOf({ state: 'done' }, { state: 'done', endedAt: 2 * MINUTE });
    expect(statusOf(inputOf({ live: liveOf(done) })).subject).toEqual({ head: '#61 done', branch: '', duration: '', next: '' });
  });

  it('paused: the line that lifts it, which is half of the pause and no key (E137, slice 6a)', () => {
    // A restart's pause: the worker died `done` with the daemon, the task is not done — it waits on `/resume 61`.
    const paused = treeOf({ state: 'done' }, { state: 'paused', summary: 'paused by a restart — /resume 61' });
    const s = statusOf(inputOf({ live: liveOf(paused) }));
    expect(s.subject).toEqual({ head: '#61 paused', branch: '', duration: '', next: '/resume 61' });
    expect(statusSaid(s)).toContain('#61 paused /resume 61');
  });

  // P14 on a two-core box: the bar said `#61 queued` and nothing else, so a machine holding one worker looked like
  // Briefy doing nothing. What holds it is the row's own reason, as the daemon wrote it (`core/limits.ts queuedLine`).
  it('queued: what holds it, as the row says it — the place, and the machine or the limit in the way', () => {
    const held = { ...treeOf({}, { state: 'queued', workers: [], startedAt: 0, lastAction: 'queued · 2nd for a slot · this machine holds 1' }), workers: {} };
    expect(statusOf(inputOf({ live: liveOf(held) })).subject).toEqual({ head: '#61 queued', branch: '', duration: '', next: '2nd for a slot · this machine holds 1' });
    // A row with no reason yet says the state alone, never an empty pair of dots.
    const bare = { ...treeOf({}, { state: 'queued', workers: [], startedAt: 0 }), workers: {} };
    expect(statusOf(inputOf({ live: liveOf(bare) })).subject).toEqual({ head: '#61 queued', branch: '', duration: '', next: '' });
  });

  it('nothing selected: where you are — the repo and its branch', () => {
    // The branch is a word of its own, so the bar can ink it green (the owner, 2026-09-24).
    expect(statusOf(inputOf({ subject: null })).subject).toEqual({ head: 'p-map', branch: 'main', duration: '', next: '' });
    expect(statusOf(inputOf({ subject: null, branch: '' })).subject).toEqual({ head: 'p-map', branch: '', duration: '', next: '' });
    expect(statusSaid(statusOf(inputOf({ subject: null })))).toContain('p-map · main');
  });

  it('says the daemon is gone in the place of the state, whatever the ghost frame shows (T36)', () => {
    expect(statusOf(inputOf({ gone: true })).subject).toEqual({ head: GONE, branch: '', duration: '', next: '' });
    expect(statusOf(inputOf({ gone: true, subject: null })).subject.head).toBe(GONE);
    expect(statusSaid(statusOf(inputOf({ gone: true })))).toContain(GONE);
  });

  it('says Briefy is busy while the daemon runs and answers nothing, and gone over busy once its socket is lost', () => {
    expect(statusOf(inputOf({ daemonBusy: true })).subject).toEqual({ head: BUSY, branch: '', duration: '', next: '' });
    expect(statusOf(inputOf({ daemonBusy: true, subject: null })).subject.head).toBe(BUSY);
    expect(statusOf(inputOf({ daemonBusy: true, gone: true })).subject.head).toBe(GONE);
  });
});

describe('the right side: the context gauge, the model and the spend', () => {
  it('the selected worker’s window, the model the vendor served it with, and the task’s dollars', () => {
    const s = statusOf(inputOf());
    expect(s.ctx).toEqual({ share: 68_000 / WINDOW, used: '68k', window: '200k' });
    expect(s.model).toBe('haiku-4-5');
    expect(s.spend).toBe('$0.12');
  });

  // **The bill is the task's, the gauge is the worker's** (the 2026-09-22 drive, row 6). The bar took both off the
  // same node, so a task whose tester had spent `$0.78` before the builder started read `$0.24` — the builder's
  // share — while a developer was deciding on that number whether to let it keep going.
  it('the whole task’s spend, not the worker the gauge belongs to', () => {
    const tree = treeOf({ costUsd: 0.24 }, { costUsd: 1.03 });
    expect(statusOf(inputOf({ live: liveOf(tree) })).spend).toBe('$1.03');
  });

  it('the adapter where no model was named, and no dollars where the vendor reported none', () => {
    // A plan login reports no price. The tokens are already on this row, so the spend slot is simply empty —
    // `$0.00` would be a lie and `68k ctx` beside `68k/200k` would be the one number written twice.
    const s = statusOf(inputOf({ live: liveOf(treeOf({ model: '', costUsd: 0 }, { costUsd: 0 })) }));
    expect(s.model).toBe('stream');
    expect(s.spend).toBe('');
  });

  it('with nothing selected it is the front’s own window, named the front’s own short way', () => {
    const fronts = { chosen: true, fronts: [{ id: 'plan-a:model-a', model: 'model-a', mark: '✳', short: 'short-a', quota: 'plan' as const, priced: true, selected: true }], roles: [] };
    expect(statusOf(inputOf({ subject: null, fronts })).model).toBe('✳ short-a');
    expect(statusOf(inputOf({ subject: null })).model).toBe('model-a');
  });

  // Task row 109: the same model on your plan and on your API key read the same on the bar — the key's now says so.
  it('the front on your API key says so beside its name, and the reader says it whole', () => {
    const fronts = { chosen: true, fronts: [{ id: 'key-a:model-a', model: 'model-a', mark: '✳', short: 'short-a', quota: 'api' as const, priced: true, selected: true }], roles: [] };
    const s = statusOf(inputOf({ subject: null, screen: initial('key-a:model-a'), fronts }));
    expect([s.model, s.billed]).toEqual(['✳ short-a', 'api']);
    expect(statusSaid(s)).toContain('✳ short-a on your api key');
  });

  it('a task on your API key says so after its model; one on this machine does not', () => {
    expect(statusOf(inputOf({ live: liveOf(treeOf({ adapter: 'raw-openai', model: 'model-k' })) })).billed).toBe('api');
    expect(statusOf(inputOf({ live: liveOf(treeOf({ adapter: 'raw-ollama', model: 'model-l' })) })).billed).toBe('');
  });

  // Task rows 107 and 108: the machine's own fallback is in no list. Its id's tail read `no-model`; in the dry run, which
  // runs on it by design, `no model` read as a fault too.
  it('the fallback with no model signed in: `no model`, and `dry run` in the dry run', () => {
    const offline = { subject: null, screen: initial('none:no-model') };
    expect(statusOf(inputOf(offline)).model).toBe('no model');
    expect(statusOf(inputOf({ ...offline, tour: true })).model).toBe('dry run');
    expect(statusOf(inputOf({ subject: null, tour: true })).model).toBe('model-a');
  });

  // The owner, 2026-09-24: "check if all data are real and being fetched as per providers". The front's gauge read
  // a fixed 200k window and the turns' summed usage; it reads only what the vendor said of the last request now.
  it('the front’s window, count and model are the vendor’s own, once a turn has said them', () => {
    const fronts = { chosen: true, fronts: [{ id: 'plan-a:model-a', model: 'model-a', mark: '✳', short: 'short-a', quota: 'plan' as const, priced: true, selected: true }], roles: [] };
    const said = { ...initial('plan-a:model-a'), tokens: { input: 90_000, output: 4000, cacheRead: 0 }, held: 24_000, window: 1_000_000, served: 'short-b' };
    const s = statusOf(inputOf({ subject: null, screen: said, fronts }));
    expect(s.ctx).toEqual({ share: 24_000 / 1_000_000, used: '24k', window: '1M' });
    expect(s.model).toBe('✳ short-b');
    expect(statusSaid(s)).toContain('context 2% full, window 1M');
  });

  it('marks the model in the bar as asked for where the last answer named none, the chat’s and a worker’s', () => {
    const done = { type: 'turn.done' as const, turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, asked: 'model-a', seq: 2, at: 1, repo: '' };
    expect(statusOf(inputOf({ subject: null, screen: reduce(initial('plan-a:model-a'), done) })).model).toContain('model-a (asked for)');
    expect(statusOf(inputOf({ live: liveOf(treeOf({ model: 'model-b', effort: 'high', unnamed: true })) })).model).toContain('model-b (asked for) high');
  });

  it('no window the vendor never named, and no count before one was measured', () => {
    // Before the first turn nothing has been said: no gauge at all, never `0% of 200k`.
    expect(statusOf(inputOf({ subject: null })).ctx).toEqual({ share: null, used: '', window: '' });
    // A path that names no window (a raw API): the count stands alone.
    const counted = { ...initial('plan-a:model-a'), held: 24_000 };
    expect(statusOf(inputOf({ subject: null, screen: counted })).ctx).toEqual({ share: null, used: '24k', window: '' });
    expect(statusSaid(statusOf(inputOf({ subject: null, screen: counted })))).toContain('context 24k');
    // A worker whose vendor has said neither yet.
    expect(statusOf(inputOf({ live: liveOf(treeOf({ contextTokens: 0, window: 0 })) })).ctx).toEqual({ share: null, used: '', window: '' });
  });
});

describe('no standing hint and no key: only news', () => {
  // Task row 85 (the owner: "! for shell mode … in our own way"): a `!` line runs as you on this machine, and the bar
  // says so in words over the composer's pink — on a worker pane as much as with nothing selected.
  it('says what a `!` line does while one is typed, and gives way only to a card that waits or a terminal you hold', () => {
    const shell = { item: null, text: '! shell · runs on this machine, as you', short: '! shell', last: true, shell: true };
    expect(statusOf(inputOf({ subject: null, shell: true })).hint).toEqual(shell);
    expect(statusOf(inputOf({ shell: true })).hint).toEqual(shell);
    expect(statusOf(inputOf({ shell: true, asks: '#4' })).hint.text).toBe('#4 asks');
    expect(statusOf(inputOf({ shell: true, attached: true })).hint.text).toBe('');
  });

  // Slice 6a (design #286) took every key off the bar. The owner, 2026-11-28, put one back: while a terminal holds the
  // keys, the key that gives them back — a new user in a CLI had nothing on screen that said how to get out.
  it('says nothing with nothing selected, on a worker pane, or on Briefy’s own line over a room', () => {
    for (const over of [{ subject: null }, {}, { attached: true }] as const) {
      expect(statusOf(inputOf(over)).hint).toEqual({ item: null, text: '' });
    }
  });

  // The owner, 2026-11-28: while a terminal holds the keys, the bar says the way back. Given up first, it was on no bar of
  // the usual layout (the third walk: 156 columns, sidebar and board open, "#45 your turn  ctx ━━━━━━ 0% 0k/1M ·" and a
  // long model name). The model and the gauge give way to it, at every width down to a bar of a few cells.
  it('keeps the way back on the bar at every width, the model and the gauge giving way first', () => {
    const ui = { ...keyContext().ui, focus: 'pty' as const, attached: '61' };
    const held = statusOf(inputOf({ attached: true, held: true, live: liveOf(treeOf({ model: 'a-model-with-a-long-name', effort: 'xhigh' }, { room: true })) }));
    const said = (room: number): string => actionBar(held, room).cells.map((cell) => cell.text).join('');
    const widest = dockFieldOf({ columns: 156, rows: 49, ui });
    expect(said(widest)).toContain('ctrl+q to Briefy');
    expect(said(80)).toContain('ctrl+q to Briefy');
    expect(said(80)).not.toContain('a-model-with-a-long-name');
    for (let room = widest; room >= 'ctrl+q'.length; room -= 1) expect(said(room)).toContain('ctrl+q');
  });

  it('names the key that gives a terminal’s keys back, as keys.json binds it, never a spelling of its own', () => {
    expect(statusOf(inputOf({ attached: true, held: true })).hint).toEqual({ item: 'leave', text: 'ctrl+q to Briefy', short: 'ctrl+q', last: true });
    expect(statusOf(inputOf({ attached: true, held: true, leave: 'o' })).hint).toEqual({ item: 'leave', text: 'ctrl+o to Briefy', short: 'ctrl+o', last: true });
  });

  // The three readings the bar used to spell a key for, kept as cases of their own: each still says no key (slice 6a).
  const overRoom = (over: Partial<StatusInput>): StatusLine['hint'] => statusOf(inputOf({ live: liveOf(treeOf({}, { room: true })), ...over })).hint;

  it('over a room, Briefy’s line names no way on or out — rooms still keep running (2026-10-05, slice 6a)', () => {
    expect(overRoom({ attached: true })).toEqual({ item: null, text: '' });
    expect(overRoom({ attached: true }).text).not.toContain('ctrl+c');
  });

  it('in a CLI you drive, says the way back to Briefy, never the board (task row 78; the owner, 2026-11-28)', () => {
    expect(overRoom({ attached: true, held: true })).toEqual({ item: 'leave', text: 'ctrl+q to Briefy', short: 'ctrl+q', last: true });
    expect(statusOf(inputOf({ attached: true, held: true })).hint.text).not.toContain('board');
  });

  it('on the Briefy tab, names no CLI tab to go back to (task row 64, slice 6a)', () => {
    expect(statusOf(inputOf({ subject: null, attached: false })).hint).toEqual({ item: null, text: '' });
    expect(statusOf(inputOf({ attached: false })).hint.text).not.toContain('↩');
  });

  it('names who asks, where a card waits and is not drawn — no key beside it; a click on it opens the card (R7)', () => {
    const asks = { item: 'leave', text: '#141 asks', waits: true };
    expect(statusOf(inputOf({ attached: true, held: true, asks: '#141' })).hint).toEqual(asks);
    expect(statusOf(inputOf({ asks: '#141' })).hint).toEqual(asks);
  });
});

describe('the reader says the same line', () => {
  it('every part, from the same parts — it has no columns to shed into', () => {
    const said = statusSaid(statusOf(inputOf()));
    expect(said).toBe('auto-edits mode, #61 working 2m10s 5.4k tokens, context 34% full, window 200k, haiku-4-5, $0.12');
    expect(said).not.toContain('^');
  });
});

// P5 — the bar's own half of "a retired worker is not a working one". The bar names the task's **last** worker
// (`lastWorkerOf`), which is never the retired one, so `rotated: 'working'` and `rotated ∈ RUNNING` were wrong
// rather than load-bearing; and a worker told to stop had no word at all between the ask and the outcome.
describe('a worker that was retired, and one that was told to stop (P5)', () => {
  it('does not count a rotated worker as running: no word, no clock, no burn', () => {
    const s = statusOf(inputOf({ live: liveOf(treeOf({ state: 'rotated' })) }));
    // `WORD` has no entry, so the state falls through as itself rather than being dressed up as `working`...
    expect(s.subject.head).toBe('#61 rotated');
    // ...and `RUNNING` does not hold it, so it keeps neither an elapsed nor a burn.
    expect(s.subject.duration).toBe('');
    expect(s.subject.next).toBe('');
  });

  it('says `stopping` while a worker it was told to stop has not stopped, and keeps its clock', () => {
    const s = statusOf(inputOf({ live: liveOf(treeOf(), [], ['61']) }));
    expect(s.subject.head).toBe('#61 stopping');
    // Still burning until it reaches its checkpoint, so the row still has an elapsed worth reading.
    expect(s.subject.duration).not.toBe('');
    expect(statusSaid(s)).toContain('#61 stopping');
  });

  it('outranks the card the worker was sitting on — you asked for the thing to go', () => {
    const s = statusOf(inputOf({ live: liveOf(treeOf({ state: 'waiting' }), ['61'], ['61']) }));
    expect(s.subject.head).toBe('#61 stopping');
  });

  it('is over once the worker has stopped: the outcome is what the row says, not the ask', () => {
    const s = statusOf(inputOf({ live: liveOf(treeOf({ state: 'failed' }, { state: 'failed' }), [], ['61']) }));
    expect(s.subject.head).toBe('#61 failed');
  });

  it('says `stopped` once a kill you made is over — the store keeps `failed`, the bar does not (T66 row 2)', () => {
    const killed = treeOf({ state: 'failed' }, { state: 'failed', summary: 'killed by you: stopped with /kill', endedAt: 2 * MINUTE });
    expect(statusOf(inputOf({ live: liveOf(killed, [], ['61']) })).subject).toEqual({ head: '#61 stopped', branch: '', duration: '', next: '' });
  });

  it('says `merged` once the branch is merged — its worker stays `done` (task row 54)', () => {
    const merged = treeOf({ state: 'done' }, { state: 'merged', endedAt: 2 * MINUTE });
    expect(statusOf(inputOf({ live: liveOf(merged, [], []) })).subject).toMatchObject({ head: '#61 merged', next: '' });
  });
});


// Sign in on the fly (2026-10-05): the one interruption — a room you hold whose CLI shows its own login screen anyway.
describe('a room whose CLI is not signed in', () => {
  it('says so on the bar, the last thing a short bar gives up — the key that signs in is the `?` overlay’s (slice 6a)', () => {
    expect(statusOf(inputOf({ attached: true, held: true, signedOut: true })).hint).toEqual({ item: 'leave', text: 'not signed in', waits: true });
  });

  it('says nothing of it where you do not hold that room', () => {
    expect(statusOf(inputOf({ attached: false, signedOut: true })).hint.text).not.toContain('not signed in');
  });
});

// A room's model and effort chosen inside its CLI (2026-10-05, `room-chosen.ts`): the bar says both, as the CLI's own
// status line does — `gpt-5.6-terra medium`.
describe('the model a worker runs on', () => {
  it('says its effort beside it where a switch said one, and the model alone where none did', () => {
    let tree = reduceTree(emptyTree(), { type: 'task.created', taskId: '9', brief: '', compiled: null, seq: 0, at: 0, repo: 'r' });
    tree = reduceTree(tree, { type: 'task.started', taskId: '9', workerId: 'w9', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 1, at: 1, repo: 'r' });
    tree = reduceTree(tree, { type: 'worker.retargeted', taskId: '9', workerId: 'w9', model: 'gpt-5.6-terra', effort: 'medium', seq: 2, at: 2, repo: 'r' });
    const live = { ...inputOf().live, tree };
    expect(statusOf(inputOf({ live, subject: '9' })).model).toBe('gpt-5.6-terra medium');
    tree = reduceTree(tree, { type: 'worker.retargeted', taskId: '9', workerId: 'w9', model: 'm-2', effort: '', seq: 3, at: 3, repo: 'r' });
    expect(statusOf(inputOf({ live: { ...live, tree }, subject: '9' })).model).toBe('m-2');
  });
});


// Task row 115: what an agent has left, on the bar — the plan's window nearest its end once three quarters are gone, in
// the ink of how near, and whether a click on the gauge has a card to open.
describe('what the agent has left, on the bar (task row 115)', () => {
  const NOW = 3 * MINUTE + 10_000;
  const resets = NOW + 90 * MINUTE;
  const meterAt = (used: number, resetsAt = resets): NonNullable<WorkerNode['meter']> => ({ context: { used: 50_000, window: WINDOW }, limits: [{ used, resets: resetsAt, minutes: 300 }, { used: 20, resets: resetsAt + 6 * 24 * 60 * MINUTE, minutes: 10_080 }] });
  const lineWith = (meter: WorkerNode['meter']) => statusOf(inputOf({ live: liveOf(treeOf({ meter, ...(meter?.context === undefined ? {} : { contextTokens: meter.context.used ?? 0, window: meter.context.window }) })) }));

  it('below three quarters: the window and its share alone, and a card to open', () => {
    const s = lineWith(meterAt(40));
    expect(s.limit).toEqual({ text: '5-hour 40%', level: 'ok' });
    expect([s.usage, s.ctx.share]).toEqual([true, 0.25]);
  });

  it('from three quarters: the window by its name, its share and when it resets, yellow then red', () => {
    expect(lineWith(meterAt(82)).limit?.text).toMatch(/^5-hour 82% · resets \d{1,2}:\d\d [ap]m$/u);
    expect(lineWith(meterAt(82)).limit?.level).toBe('warn');
    expect(lineWith(meterAt(95)).limit?.level).toBe('fail');
    expect(lineWith(meterAt(100)).limit?.text).toMatch(/^5-hour limit reached · resets /u);
  });

  it('a window past its reset says nothing until the CLI speaks again: the next fullest is said', () => {
    expect(lineWith(meterAt(100, NOW - 1)).limit).toEqual({ text: 'Weekly 20%', level: 'ok' });
  });

  it('has no plan window on a key or a local model, whatever an older log still holds', () => {
    for (const billing of ['api', 'local'] as const) expect(lineWith({ ...meterAt(95), billing }).limit).toBeUndefined();
  });

  it('says the last 24 hours’ money on the chat’s bar once it is known, and never a nought for unknown', () => {
    const day = (d: Parameters<typeof statusOf>[0]['day'], subject: string | null = null) => statusOf(inputOf({ subject, day: d })).day;
    expect(day({ spentUsd: 2.52, ceilingUsd: 20 })).toEqual({ text: '24h $2.52/$20', level: 'ok' });
    expect(day({ spentUsd: 7, ceilingUsd: 7.5 })).toEqual({ text: '24h $7.00/$7.50', level: 'fail' });
    expect(day({ spentUsd: 0, ceilingUsd: 20 })?.text).toBe('24h $0.00/$20');
    expect([day({ spentUsd: null, ceilingUsd: 20 }), day(null), day(undefined)]).toEqual([undefined, undefined, undefined]);
    expect(day({ spentUsd: 2.52, ceilingUsd: 20 }, '61')).toBeUndefined();
    expect(statusSaid(statusOf(inputOf({ subject: null, day: { spentUsd: 2.52, ceilingUsd: 20 } })))).toContain('$2.52/$20 in 24 hours');
  });

  it('every worker has its card — one whose CLI says nothing has it say so; the chat only where its gauge has a count', () => {
    expect(statusOf(inputOf({ live: liveOf(treeOf({ contextTokens: 0, window: 0 })) })).usage).toBe(true);
    expect(statusOf(inputOf({ subject: null })).usage).toBe(false);
    expect(statusSaid(lineWith(meterAt(82)))).toContain('5-hour 82%');
  });

  it('does not keep a stale context gauge after compaction, or turn unknown context into zero', () => {
    const s = statusOf(inputOf({ live: liveOf(treeOf({ contextTokens: 50000, window: WINDOW, meter: { context: { window: WINDOW }, limits: [] } })) }));
    expect(s.ctx).toEqual({ share: null, used: '', window: '200k' });
  });

  it('keeps a near-limit reading below reached when rounding would produce 100', () => {
    expect(lineWith(meterAt(99.6)).limit?.text).toContain('>99%');
    expect(lineWith(meterAt(99.6)).limit?.text).not.toContain('reached');
  });

  it('shows a shared connection warning on the Briefy front, while keeping its own context', () => {
    const meter = { ...meterAt(99), limitsAt: NOW, allowanceScope: 'default' };
    const tree = treeOf({ meter, adapter: 'agent-x' });
    const base = inputOf();
    const fronts = { chosen: true, fronts: [{ id: base.screen.candidate, model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'agent-x' }], roles: [] };
    const s = statusOf(inputOf({ subject: null, fronts, live: liveOf(tree), screen: { ...base.screen, held: 19000, window: 1000000 } }));
    expect(s.limit?.text).toContain('99%');
    expect(s.ctx.share).toBe(0.019);
    const fresh = statusOf(inputOf({ subject: null, fronts, live: liveOf(tree), screen: { ...base.screen, held: null, window: null } }));
    expect(fresh.usage).toBe(true);
    expect(fresh.limit?.text).toContain('99%');
  });
});

describe('account scope in the bottom bar', () => {
  const usage = { input: 900000, output: 5000, since: 0, weekReset: 900000, accountUsed: 92, observed: 100000, stopAt: null, stopped: false, enabled: true };
  const fronts = { chosen: true, fronts: [], roles: [], nativeUsage: usage };

  it('keeps native token totals out of other agents and preserves their task spend', () => {
    const line = statusOf(inputOf({ fronts }));
    expect(line.spend).toBe('$0.12');
    expect(line.limit).toBeUndefined();
    expect(statusSaid(line)).not.toMatch(/Briefy week|905k|92%/u);
  });

  it('shows the native account warning only for its worker or current chat', () => {
    const native = statusOf(inputOf({ fronts, live: liveOf(treeOf({ adapter: 'codex-native' })) }));
    expect(native.limit?.text).toContain('Weekly 92%');
    const chat = statusOf(inputOf({ fronts, subject: null, screen: initial('codex-native-thread:model') }));
    expect(chat.limit?.text).toContain('Weekly 92%');
    expect(chat.spend).toBe('');
    const otherChat = statusOf(inputOf({ fronts, subject: null }));
    expect(otherChat.limit).toBeUndefined();
    expect(otherChat.spend).toBe('');
    const removed = statusOf(inputOf({ fronts, subject: 'missing', screen: initial('codex-native-thread:model') }));
    expect(removed.limit).toBeUndefined();
  });

  it('drops native warnings after reset and leaves unknown usage unknown', () => {
    const base = inputOf({ fronts, live: liveOf(treeOf({ adapter: 'codex-native' })) });
    expect(statusOf({ ...base, live: { ...base.live, now: usage.weekReset } }).limit).toBeUndefined();
    expect(statusOf({ ...base, fronts: { ...fronts, nativeUsage: { ...usage, accountUsed: null } } }).limit).toBeUndefined();
  });
});

// The daemon's word on an update (2026-12-11) reaches the row as the pill, and the reader hears it in the same words.
describe('the update pill on the status line', () => {
  it('is drawn from what the daemon last said, and gone when it says none', () => {
    const shown = { kind: 'restart', version: '0.2.0', how: '' } as const;
    const line = statusOf(inputOf({ update: shown }));
    expect([line.update, actionBar(line, 140).cells.at(-1)?.text, statusSaid(line).endsWith('0.2.0 ready')]).toEqual([shown, ' ↻ 0.2.0 ready ', true]);
    expect([statusOf(inputOf({ update: null })).update, statusOf(inputOf()).update]).toEqual([undefined, undefined]);
  });
});
