// The model picker (§6): what its `✓` means, which role its title is about, and what a pick actually sends.
//
// Three things read as "it did not save". The tick sat on the front's own row whatever role was open, so
// picking a worker model left the mark where it already was. The dialog closed on the pick, so the saved state
// was only visible on reopening. And the title said `worker` while the keys were still answering for the front,
// because the title read `roleAt(pickFor)` and the keys read `pickTarget`.
import { LOCAL_OFFER } from './derive.js';
import { searchedPicker } from './picker-search.js';
import { describe, expect, it } from 'vitest';
import { planFrame } from './screens/frame.js';
import { compose, renderGrid } from '../engine/grid.js';
import { modalsOf } from './screens/cockpit-modals.js';
import { pickerKey } from './keymap-screens.js';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { frameInput, frontList, rowTexts } from '../evals/frame-fixture.js';
import { cockpitFrom } from './screens/cockpit-live.js';
import { cockpitScreen } from './screens/cockpit.js';
import type { FrontListResult, SettingsView } from '../core/rpc.js';
import { SETTINGS_DEMO } from './screens/settings-dialog.js';
import type { Command, KeyFlags } from './keymap.js';
import { SHOWN_ROLES, type Role } from '../core/roles.js';
import { rideOf } from './screens/model-words.js';
import { groupedRows } from './screens/picker-rows.js';

/** Which tab a role is: by name, never by the number it happens to sit at — a role added to the table moves
 *  every one after it, and a test that pinned the number would fail for the one reason that is not a defect. */
const tab = (role: Role): number => SHOWN_ROLES.indexOf(role);

/** The columns the work area and the diff beside it have, and the dock's inner columns under them: what a
 *  dialog's own width is held under (§6), and where the `/` menu lays its rows out. */
const WIDTHS = { cols: 94, dock: 90, menuRoom: 7 };

const list = (over: Partial<FrontListResult> = {}): FrontListResult => ({ ...frontList({ worker: 'v:big', by: 'chosen for this role' }), ...over });

type Drawn = { readonly title: string; readonly lines: readonly string[]; readonly sections: readonly string[]; readonly section?: number };
const drawnOf = (modal: ReturnType<typeof modalsOf>[number] | undefined): Drawn => ({ title: modal?.title ?? '', lines: (modal?.cells ?? []).map((row) => row.map((cell) => cell.text).join('')), sections: modal?.sections ?? [], ...(modal?.section === undefined ? {} : { section: modal.section }) });
/** The picker as the cockpit draws it, for the role at `pickFor`: its rows as text, since the grammar draws
 *  them cell by cell (`dialog.ts options`): the model, `✔` on the current one, then where it comes from in a
 *  quiet column — the reference CLI's own picker row. */
/** The rows that are choices — not the headings over their groups (task row 125). */
const opts = (d: Drawn): readonly string[] => d.lines.filter((l) => /\d+\.\s/u.test(l));
const picker = (pickFor: number, fronts: FrontListResult = list(), settings: SettingsView | null = null): Drawn => {
  const f = frameInput();
  const modal = modalsOf({ ...f, fronts, extra: { ...f.extra, settings }, ui: { ...f.ui, picking: true, pickFor, pick: -1 } }, WIDTHS).at(-1);
  expect(modal).toBeDefined();
  return drawnOf(modal);
};

describe('what the picker’s tick means', () => {
  it('for Briefy it is the front’s own selection', () => {
    const you = picker(0);
    expect(you.title).toBe('model for briefy');
    expect(opts(you)[0]).toContain('✔');
    expect(opts(you)[1]).not.toContain('✔');
  });

  it('for a role it is the row that role runs on, with the rule that decided it', () => {
    const worker = picker(tab('worker'));
    expect(worker.title).toBe('model for worker');
    // The front's own row loses the tick here: this dialog is not about the front.
    expect(opts(worker)[0]).not.toContain('✔');
    expect(opts(worker)[1]).toContain('✔');
    expect(opts(worker)[1]).toMatch(/✔\s+chosen$/u);
  });

  it('draws one tab per role, and lights the one the dialog is for — the tester’s included (P10)', () => {
    // The tabs were a hand-written list of four while the table grew a fifth, so every tab after the tester lit
    // its neighbour: the worker's dialog said `reviewer` in the strip and `worker` in the title.
    const dialog = picker(tab('worker'));
    expect(dialog.sections).toEqual(['briefy', 'tester', 'worker', 'reviewer']);
    expect(dialog.sections[dialog.section ?? -1]).toBe('worker');
    expect(picker(tab('tester')).title).toBe('model for tester');
  });

  it('a role that fell back says so rather than reading as a choice', () => {
    expect(opts(picker(tab('reviewer')))[1]).toContain('✔');
    expect(opts(picker(tab('reviewer')))[1]).toMatch(/✔\s+fell back — not installed$/u);
    // The supervisor has no tab (task row 60): it is Briefy's own brain, and follows Briefy's model.
    expect(tab('supervisor')).toBe(-1);
  });

  // First-time walk, 2026-11-28: the worker tab said "measured in this repo" on opus while every small task ran
  // sonnet, and the reviewer tab "follows you" on a model chosen to differ from the worker's.
  it('says what smaller tasks run, and why a reviewer differs, in words a first day reads', () => {
    const base = frontList({ worker: 'v:big', by: 'measured in this repo' });
    const sized = { ...base, roles: base.roles.map((r) => (r.role === 'worker' ? { ...r, sizes: [{ size: 'small', model: 'w:small' }] } : r.role === 'reviewer' ? { ...r, by: 'follows the model you chose' } : r)) };
    expect(opts(picker(tab('worker'), sized))[1]).toMatch(/✔\s+big tasks · small tasks run small$/u);
    expect(opts(picker(tab('worker'), base))[1]).toMatch(/✔\s+did the most work here$/u);
    expect(opts(picker(tab('reviewer'), sized))[1]).toMatch(/✔\s+never the worker’s model$/u);
  });

  // Task row 125: the first start is a welcome — one line, no role chips; the roles follow what answers you.
  it('with no front chosen yet it is a welcome about Briefy’s own model alone: no chips', () => {
    const first = picker(tab('worker'), list({ chosen: false }));
    expect(first.title).toBe('welcome to briefy');
    expect(first.sections).toEqual([]);
  });
});

describe('what a row says about where its model comes from (2026-09-16: every model a sign-in offers, listed)', () => {
  const rows = (fronts: FrontListResult['fronts']): readonly string[] => picker(0, list({ fronts })).lines;

  // Task row 125: how a row is paid for is said once, over its group — never after every model.
  it('the family glyph and the model; how it is paid for is the heading over its group', () => {
    const lines = rows([
      { id: 'v:small', model: 'small', mark: '✳', short: 'small', quota: 'plan', priced: false, selected: true },
      { id: 'k:luna', model: 'luna', mark: '⬢', short: 'luna', quota: 'api', priced: true, selected: false },
    ]);
    // …and, with no model on this machine listed, the one row that says how to get one (outside first-run test, 2026-12-11).
    expect(lines.map((l) => l.trimEnd())).toEqual([' your plans', expect.stringMatching(/small ✔\s+✳$/u), '', ' API keys', expect.stringMatching(/luna\s+⬢$/u), '', ' on this machine · free', expect.stringMatching(/Ollama · get a model on this machine$/u)]);
  });

  it('a heading is nobody’s row: a press on it picks nothing', () => {
    const f = frameInput();
    const modal = modalsOf({ ...f, fronts: list(), ui: { ...f.ui, picking: true, pickFor: 0, pick: -1 } }, WIDTHS).at(-1);
    expect(modal?.picks).toEqual([null, 0, 1, null, null, 2]);
  });

  it('a model the price table has not met, on a key, says so rather than inventing a number', () => {
    const [, row] = rows([{ id: 'k:new-9', model: 'new-9', mark: '⬢', short: 'new-9', quota: 'api', priced: false, selected: true }]);
    expect(row).toMatch(/new-9 ✔\s+⬢ price unknown/u);
  });

  it('a model on this machine stands in its own group, which costs nothing (D18)', () => {
    const [head, row] = rows([{ id: 'l:qwen3:8b', model: 'qwen3:8b', mark: '⌂', short: 'qwen3:8b', quota: 'local', priced: false, selected: false }]);
    expect([head?.trim(), row?.trimEnd()]).toEqual(['on this machine · free', expect.stringMatching(/qwen3:8b\s+⌂$/u)]);
  });

  it('a row with no glyph is just the model — the fixtures and the offline candidate draw this way', () => {
    expect(rows([{ id: 'v:small', model: 'small', mark: '', short: 'small', quota: 'plan', priced: false, selected: false }])[1]?.trimEnd()).toMatch(/1\. small$/u);
  });
});

describe('what a pick sends', () => {
  const picks = (pickFor: number, fronts: FrontListResult): readonly Command[] => {
    const c = keyContext({ input: '2', fronts, ui: { ...keyContext().ui, picking: true, pickFor, pick: -1 } });
    return pickerKey(c);
  };

  it('a digit picks for the role the dialog is on', () => {
    expect(picks(tab('worker'), list())).toEqual([{ type: 'pick', index: 1, role: 'worker' }]);
  });

  it('and for you alone until a front has been chosen at all', () => {
    expect(picks(tab('worker'), list({ chosen: false }))).toEqual([{ type: 'pick', index: 1, role: 'front' }]);
  });
});

describe('public installed-CLI status', () => {
  it.each([
    { legacyIndex: 1, knownIndex: 0, headings: [' installed CLIs', ' your plans'], picks: [null, 0, null, null, 1, null, null, 2] },
    { legacyIndex: 0, knownIndex: 1, headings: [' your plans', ' installed CLIs'], picks: [null, 0, null, null, 1, null, null, 2] },
  ])('preserves each mixed-metadata group and selectable row (legacy index: $legacyIndex)', ({ legacyIndex, knownIndex, headings, picks }) => {
    const base = list();
    const [first, legacy] = base.fronts;
    if (first === undefined || legacy === undefined) throw new Error('mixed metadata needs two plan fronts');
    const known = { ...first, login: { signedIn: false, billing: null, plan: null } };
    const fronts = list({ fronts: legacyIndex === 0 ? [legacy, known] : [known, legacy] });
    const dialog = picker(0, fronts);
    expect(dialog.lines.filter((line) => /your plans|installed CLIs/u.test(line))).toEqual(headings);
    const wording = (line: string | undefined): string | undefined => line?.replace(/^ [❯ ] \d+\./u, '');
    expect(wording(opts(dialog)[legacyIndex])).toBe(wording(opts(picker(0, list({ fronts: [legacy] })))[0]));
    expect(opts(dialog)[knownIndex]).toContain('signed out');
    expect(opts(dialog)[knownIndex]).not.toContain('payment unknown');
    const f = frameInput();
    const modal = modalsOf({ ...f, fronts, ui: { ...f.ui, picking: true, pickFor: 0, pick: 1 } }, WIDTHS).at(-1);
    expect(modal?.picks).toEqual(picks);
    expect(modal?.picks?.[modal.at ?? -1]).toBe(1);
    expect(pickerKey(keyContext({ fronts, key: { ...NO_KEYS, return: true }, ui: { ...f.ui, picking: true, pickFor: 0, pick: 1 } }))).toEqual([{ type: 'pick', index: 1, role: 'front' }]);
  });

  it.each([
    { login: { signedIn: true, billing: 'plan', plan: 'Max' }, said: 'Max plan' },
    { login: { signedIn: true, billing: 'api', plan: null }, said: 'API key' },
    { login: { signedIn: true, billing: 'plan', plan: null }, said: 'signed in' },
    { login: { signedIn: true, billing: null, plan: 'unconfirmed' }, said: 'signed in' },
    { login: { signedIn: false, billing: null, plan: null }, said: 'signed out' },
    { login: { signedIn: null, billing: null, plan: null }, said: 'uses its own sign-in' },
    { login: { signedIn: null, billing: 'api', plan: null }, said: 'uses its own sign-in' },
  ] satisfies readonly { login: NonNullable<FrontListResult['fronts'][number]['login']>; said: string }[])('says $said without guessing other facts', ({ login, said }) => {
    const base = list();
    const fronts = { ...base, fronts: base.fronts.map((x) => ({ ...x, login })) };
    const dialog = picker(0, fronts);
    expect(dialog.lines[0]).toBe(' installed CLIs');
    expect(opts(dialog)[0]).toContain(said);
    expect(opts(dialog)[0]).toContain('✔');
    expect(fronts.fronts.map((x) => rideOf(x))).toEqual([said, said]);
    const words = dialog.lines.join('\n');
    // One fact a row, and no line under it (the owner, 2026-11-23: "instead of showing a lot of text").
    expect(words).not.toMatch(/Sign in with this CLI|Could not confirm sign-in|payment unknown|pay per use/u);
    expect(words).not.toContain('unconfirmed');
    expect(opts(picker(tab('worker'), fronts)).map((line) => line.includes('✔'))).toEqual([false, true]);
    expect(opts(picker(tab('worker'), fronts))[1]).toContain('chosen');
  });

  it('keeps wrapped explanations outside choice numbering and hit rows', () => {
    const drawn = groupedRows({
      items: [{ label: 'Plan' }, { label: 'Local' }, { label: 'API' }],
      paid: ['plan', 'local', 'api'], bar: 2, room: 24, planHeadings: ['installed CLIs'],
      explanations: ['Sign in with this CLI to use its login.', ''],
    });
    const text = drawn.cells.map((row) => row.map((cell) => cell.text).join('').trimEnd());
    expect(text).toEqual([' installed CLIs', '   1. Plan', ' Sign in with this CLI', ' to use its login.', '', ' on this machine · free', '   2. Local', '', ' API keys', ' ❯ 3. API']);
    expect(drawn.picks).toEqual([null, 0, null, null, null, null, 1, null, null, 2]);
  });
});

describe('the tester\'s tab follows `/tests` (task row 61)', () => {
  // Under `/tests off` no tester runs, so a model picked for it would answer nothing: its tab goes, and the tabs
  // after it close up — the title, the lit tab and the keys all read the same shorter list.
  const off = SETTINGS_DEMO.view;
  const on = off === null ? null : { ...off, tests: 'auto' };

  it('is drawn while a tester runs, and gone under off', () => {
    expect(picker(0, list(), on).sections).toEqual(['briefy', 'tester', 'worker', 'reviewer']);
    const dialog = picker(1, list(), off);
    expect(dialog.sections).toEqual(['briefy', 'worker', 'reviewer']);
    expect(dialog.title).toBe('model for worker');
    expect(dialog.sections[dialog.section ?? -1]).toBe('worker');
  });

  it('tab walks the tabs shown, and a digit picks for the one lit', () => {
    const at = (pickFor: number, key: Partial<KeyFlags>, input = ''): readonly Command[] => pickerKey(keyContext({ input, key: { ...NO_KEYS, ...key }, fronts: list(), settings: SETTINGS_DEMO, ui: { ...keyContext().ui, picking: true, pickFor, pick: -1 } }));
    expect(at(0, { tab: true })).toEqual([{ type: 'patch', patch: { pickFor: 1, pick: -1 } }]);
    expect(at(2, { tab: true })).toEqual([{ type: 'patch', patch: { pickFor: 0, pick: -1 } }]);
    expect(at(1, {}, '2')).toEqual([{ type: 'pick', index: 1, role: 'worker' }]);
  });
});

// Task row 109: the place you pick a model is the place you get a key — a vendor with none is a row, one switched off another.
describe('your own API keys in the picker', () => {
  const keys: NonNullable<FrontListResult['keys']> = [
    { vendor: 'v1', name: 'First API key', state: 'none', source: '' },
    { vendor: 'v2', name: 'Second API key', state: 'off', source: 'sealed' },
    { vendor: 'v3', name: 'Third API key', state: 'on', source: 'env' },
  ];
  const fronts = list({ keys });
  const press = (pick: number): readonly Command[] => pickerKey(keyContext({ fronts, key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, picking: true, pickFor: 0, pick } }));

  it('draws a row to paste one, and one to turn one on — a key that is on is its models already', () => {
    const lines = picker(0, fronts).lines;
    expect(lines.some((l) => l.includes('+ First API key'))).toBe(true);
    expect(lines.some((l) => l.includes('Second API key') && l.includes('off · ↵ turns it on'))).toBe(true);
    expect(lines.some((l) => l.includes('+ Third API key') || l.includes('Third API key off'))).toBe(false);
  });

  // An outside review, 2026-12-11: a key in your shell wins over a pasted one, as each vendor's CLI lets it — so the
  // picker says which is used, over the rows that run on it.
  it('names over the API rows a key that comes from your shell, and nothing more for one you pasted', () => {
    const heading = (k: NonNullable<FrontListResult['keys']>): string | undefined => picker(0, list({ keys: k })).lines.find((l) => l.startsWith(' API keys'))?.trimEnd();
    expect(heading(keys)).toBe(' API keys · Third API key from your shell');
    expect(heading([{ vendor: 'v1', name: 'First API key', state: 'none', source: '' }, { vendor: 'v3', name: 'Third API key', state: 'on', source: 'sealed' }])).toBe(' API keys');
  });

  // 2026-11-27: a key its vendor refuses read `on` on every surface for two weeks, while every call on it failed.
  it('offers a new paste for a key that is on and refused by its vendor, by its own name', () => {
    const refused = list({ keys: [{ vendor: 'v3', name: 'Third API key', state: 'on', source: 'sealed', refused: true }] });
    const lines = picker(0, refused).lines;
    expect(lines.some((l) => l.includes('Third API key') && !l.includes('+ Third') && l.includes('refused by its vendor · ↵ pastes a new one'))).toBe(true);
    const enter = pickerKey(keyContext({ fronts: refused, key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, picking: true, pickFor: 0, pick: refused.fronts.length } }));
    expect(enter).toContainEqual({ type: 'line', text: '/key v3 pick' });
  });

  // Task row 125: what your plan gives with a key is said beside it — and only where your plan gives something.
  it('says what your plan gives with a key, where it gives something, and how it is paid else', () => {
    const lines = picker(0, list({ keys: [{ vendor: 'v1', name: 'First API key', state: 'none', source: '', perk: 'your plan includes credit' }, { vendor: 'v2', name: 'Second API key', state: 'none', source: '' }] })).lines;
    expect(lines.some((l) => l.includes('+ First API key') && l.includes('your plan includes credit'))).toBe(true);
    expect(lines.some((l) => l.includes('+ Second API key') && l.includes('pay as you go'))).toBe(true);
  });

  it('Enter on a key keeps the picker underneath for Back, or turns the key on', () => {
    const n = fronts.fronts.length;
    expect(press(n)).toEqual([{ type: 'line', text: '/key v1 pick' }]);
    expect(press(n + 1)).toContainEqual({ type: 'line', text: '/key v2 on' });
    expect(press(0)).toEqual([{ type: 'pick', index: 0, role: 'front' }]);
  });

  it('walks onto them with the arrows and round to the top', () => {
    const down = (pick: number): readonly Command[] => pickerKey(keyContext({ fronts, key: { ...NO_KEYS, downArrow: true }, ui: { ...keyContext().ui, picking: true, pickFor: 0, pick } }));
    // The last is the model on this machine, offered after the keys (2026-12-11); Enter on it says how to get one.
    const last = fronts.fronts.length + 2;
    expect(down(last - 1)).toEqual([{ type: 'patch', patch: { pick: last } }]);
    expect(down(last)).toEqual([{ type: 'patch', patch: { pick: 0 } }]);
    expect(press(last)).toEqual([{ type: 'say', text: `a model on this machine: ${LOCAL_OFFER.steps}` }]);
    expect(LOCAL_OFFER.steps).toContain('`ollama pull` a model');
  });
});


it('shows missing-model guidance without turning it into a selectable model', () => {
  const notice = 'Codex detected · native login is off in this instance. /codex-login native shows setup; restart to apply.';
  const f = frameInput();
  for (const cols of [80, 120]) {
    const fronts = list({ notice });
    const modal = modalsOf({ ...f, fronts, ui: { ...f.ui, picking: true, pickFor: tab('worker'), pick: 1 } }, { ...WIDTHS, cols }).at(-1);
    const drawn = drawnOf(modal);
    expect(drawn.lines.join(' ')).toContain('native login is off');
    expect(modal?.picks?.filter((p) => p !== null)).toEqual([0, 1]);
    expect(modal?.picks?.[modal.at ?? 0]).toBe(1);
    const frame = { ...f, fronts, size: { columns: cols, rows: 40 }, ui: { ...f.ui, picking: true, pickFor: tab('worker'), pick: 1 } };
    const rendered = renderGrid(compose(planFrame(frame), { cols, rows: 40, ground: '' })).join('\n');
    expect(rendered).toContain('model for worker');
    expect(rendered).toContain('native login is off');
    expect(rendered).toContain('2. big');
  }
});

// The third walk: a worker's tab listed `Codex · chat only`, `Cursor · chat only`, `Copilot · chat only`, each refused
// when picked. A row the role cannot run on is not listed; the CLI's own models, its way to the role, still are.
it('leaves installed Codex off the worker tab, while its named models keep the worker selection under its name', () => {
  const fronts = list({ fronts: [
    { id: 'codex-native-thread:cli', model: 'default', short: 'Codex · installed CLI', mark: '', quota: 'plan', priced: false, selected: true },
    { id: 'codex-native-thread:gpt-6.1-sol', model: 'gpt-6.1-sol', short: 'gpt-6.1-sol · own login', mark: '', quota: 'plan', priced: false, selected: false },
  ], roles: [{ role: 'worker', model: 'codex-native:gpt-6.1-sol', front: 'codex-native-thread:gpt-6.1-sol', by: 'chosen for this role', why: '' }] });
  const worker = picker(tab('worker'), fronts);
  expect(opts(worker)).toHaveLength(1);
  expect(opts(worker)[0]).toContain('gpt-6.1-sol ✔');
  expect(worker.lines.join('\n')).toContain('Codex models');
  expect(opts(picker(0, fronts))[0]).toContain('Codex');
  expect(opts(picker(0, fronts))[0]).not.toContain('chat only');
});

it('lists a model server\'s row for the chat, plainly, and not for a role that spawns', () => {
  const fronts = list({ fronts: [{ id: 'openai-compat:box:some-model', model: 'some-model', short: 'some-model · box', mark: '', quota: 'api', priced: false, selected: true }] });
  expect(opts(picker(tab('worker'), fronts)).filter((row) => row.includes('some-model'))).toHaveLength(0);
  expect(opts(picker(tab('reviewer'), fronts)).filter((row) => row.includes('some-model'))).toHaveLength(0);
  expect(opts(picker(0, fronts)).filter((row) => row.includes('some-model') && !row.includes('chat only'))).toHaveLength(1);
});

// Live drive, 2026-12-15: `10` on a list that numbered its tenth row took row 1 — a chat on a key moved to the plan.
it('numbers the nine rows a key takes, and draws the rest without a number', () => {
  const fronts = list({ fronts: Array.from({ length: 11 }, (_, i) => ({ id: `acme:m${String(i + 1)}`, model: `m${String(i + 1)}`, short: `m${String(i + 1)}`, mark: '', quota: 'api' as const, priced: true, selected: i === 0 })) });
  const rows = picker(0, fronts).lines.filter((l) => /\bm\d/u.test(l)).map((l) => l.replace('❯', ' ').trim().split(/\s+/u).slice(0, 2).join(' '));
  expect(rows.slice(8)).toEqual(['9. m9', 'm10', 'm11']);
});

// The owner, 2026-11-23: "most classic minimal instead of showing a lot of text", and that one CLI's models were not rows.
it('heads each installed CLI’s models with its name, and no row repeats what its heading says', () => {
  const login = { signedIn: true, billing: 'plan' as const, plan: 'max' };
  const fronts = list({ fronts: [
    { id: 'acme:cli', model: 'default', short: 'Acme · installed CLI', mark: '', quota: 'plan', priced: false, selected: true, login },
    { id: 'codex-native-thread:cli', model: 'default', short: 'Codex · installed CLI', mark: '', quota: 'plan', priced: false, selected: false, login: { ...login, plan: 'ChatGPT' } },
    { id: 'acme:big-5', model: 'big-5', short: 'big-5', mark: '', quota: 'plan', priced: false, selected: false },
    { id: 'codex-native-thread:gpt-6.1-sol', model: 'gpt-6.1-sol', short: 'gpt-6.1-sol · own login', mark: '', quota: 'plan', priced: false, selected: false },
  ] });
  const drawn = (list: typeof fronts, to = 0): readonly string[] => picker(to, list).lines.map((l) => l.trimEnd().replace(/\s+/gu, ' '));
  // One CLI's models at a time: the one you are on (the owner: "i select [one] then i am able to select both … why?").
  expect(drawn(fronts)).toEqual([' installed CLIs', ' ❯ 1. Acme ✔ max plan', ' 2. Codex ChatGPT plan', '', ' Acme models', ' 3. big-5', '', ' on this machine · free', ' 4. Ollama · get a model on this machine']);
  const other = { ...fronts, fronts: fronts.fronts.map((x) => ({ ...x, selected: x.id === 'codex-native-thread:cli' })) };
  expect(drawn(other)).toEqual([' installed CLIs', ' 1. Acme max plan', ' ❯ 2. Codex ✔ ChatGPT plan', '', ' Codex models', ' 3. gpt-6.1-sol', '', ' on this machine · free', ' 4. Ollama · get a model on this machine']);
  // A digit takes the row drawn there, by its place in the whole list; a search reads every row.
  const f = frameInput();
  expect(pickerKey(keyContext({ fronts: other, input: '3', ui: { ...f.ui, picking: true, pickFor: 0, pick: -1 } }))).toEqual([{ type: 'pick', index: 3, role: 'front' }]);
  expect(searchedPicker(other, 'big', 'front').indexes).toEqual([2]);
  // The model on this machine is drawn 4th and taken by 4 (2026-12-11).
  expect(pickerKey(keyContext({ fronts: other, input: '4', ui: { ...f.ui, picking: true, pickFor: 0, pick: -1 } }))).toEqual([{ type: 'say', text: `a model on this machine: ${LOCAL_OFFER.steps}` }]);
  // For a role that spawns, a CLI whose own row is chat only keeps its models listed: they are the only way to it.
  expect(drawn(fronts, tab('worker')).filter((l) => l.endsWith('models'))).toEqual([' Codex models']);
});

// The third walk: Tab from the worker's tab to the reviewer's narrowed the box, and the chat showed at its sides.
it('keeps one box width from role tab to role tab, the widest tab’s', () => {
  const f = frameInput();
  const fronts = frontList({ worker: 'v:big', by: 'chosen for this role, and the reason it was chosen is a long one' });
  const shown = (pickFor: number): readonly string[] => rowTexts(cockpitScreen(cockpitFrom({ ...f, fronts, ui: { ...f.ui, picking: true, pickFor, pick: -1 } })));
  const box = (pickFor: number): number => {
    const top = shown(pickFor).find((r) => r.includes('╭─ model for')) ?? '';
    return top.indexOf('╮') - top.indexOf('╭');
  };
  // Only the worker's tab says the long reason: the one tab that is wider on its own.
  expect(SHOWN_ROLES.filter((role) => shown(tab(role)).join('\n').includes('a long one'))).toEqual(['worker']);
  const widths = SHOWN_ROLES.map((role) => box(tab(role)));
  expect(widths[0]).toBeGreaterThan(0);
  expect(new Set(widths).size).toBe(1);
});
