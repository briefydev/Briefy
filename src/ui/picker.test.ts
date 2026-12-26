// The model picker (§6): what its `✓` means, which role its title is about, and what a pick actually sends.
//
// Three things read as "it did not save". The tick sat on the front's own row whatever role was open, so
// picking a worker model left the mark where it already was. The dialog closed on the pick, so the saved state
// was only visible on reopening. And the title said `worker` while the keys were still answering for the front,
// because the title read `roleAt(pickFor)` and the keys read `pickTarget`.
import { knownIn, LOCAL_OFFER } from './derive.js';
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

const list = (over: Partial<FrontListResult> = {}): FrontListResult => ({ ...frontList({ worker: 'v:big', by: 'chosen for this role', said: 'you chose it' }), ...over });

type Drawn = { readonly title: string; readonly lines: readonly string[]; readonly sections: readonly string[]; readonly section?: number };
const drawnOf = (modal: ReturnType<typeof modalsOf>[number] | undefined): Drawn => ({ title: modal?.title ?? '', lines: (modal?.cells ?? []).map((row) => row.map((cell) => cell.text).join('')), sections: modal?.sections ?? [], ...(modal?.section === undefined ? {} : { section: modal.section }) });
/** The picker as the cockpit draws it, for the role at `pickFor`: its rows as text, since the grammar draws
 *  them cell by cell (`dialog.ts options`): the model, `✔` on the current one, then where it comes from in a
 *  quiet column — the reference CLI's own picker row. */
/** The rows that are choices — not the headings over their groups (task row 125). */
const opts = (d: Drawn): readonly string[] => d.lines.filter((l) => /\d+\.\s/u.test(l));
const pickerModal = (pickFor: number, fronts: FrontListResult, settings: SettingsView | null = null): ReturnType<typeof modalsOf>[number] | undefined => {
  const f = frameInput();
  return modalsOf({ ...f, fronts, extra: { ...f.extra, settings }, ui: { ...f.ui, picking: true, pickFor, pick: -1 } }, WIDTHS).at(-1);
};
const picker = (pickFor: number, fronts: FrontListResult = list(), settings: SettingsView | null = null): Drawn => {
  const modal = pickerModal(pickFor, fronts, settings);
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

  it('for a role it is the row that role runs on, with the reason the daemon decided it by', () => {
    const worker = picker(tab('worker'));
    expect(worker.title).toBe('model for worker');
    // The front's own row loses the tick here: this dialog is not about the front.
    expect(opts(worker)[0]).not.toContain('✔');
    expect(opts(worker)[1]).toContain('✔');
    expect(opts(worker)[1]).toMatch(/✔\s+you chose it$/u);
  });

  it('draws one tab per role, and lights the one the dialog is for', () => {
    const dialog = picker(tab('worker'));
    expect(dialog.sections).toEqual(['briefy', 'worker', 'reviewer']);
    expect(dialog.sections[dialog.section ?? -1]).toBe('worker');
  });

  it('a role that fell back says so rather than reading as a choice', () => {
    expect(opts(picker(tab('reviewer')))[1]).toContain('✔');
    expect(opts(picker(tab('reviewer')))[1]).toMatch(/✔\s+w:big is not installed any more$/u);
    // The supervisor has no tab (task row 60): it is Briefy's own brain, and follows Briefy's model.
    expect(tab('supervisor')).toBe(-1);
  });

  it('draws a local model’s window on its row, and says when Briefy’s chat does not fit in it', () => {
    const base = list();
    const local: FrontListResult['fronts'][number] = { id: 'ollama:m', model: 'm', short: 'm', mark: '', quota: 'local', priced: false, selected: false };
    const drawn = (window?: number | null): string => opts(picker(0, { ...base, fronts: [...base.fronts, window === undefined ? local : { ...local, window }] })).at(-1) ?? '';
    expect([drawn(32_768), drawn(4096), drawn(null), drawn()].map((row) => row.replace(/^\s*\d+\.\s+m\s*/u, ''))).toEqual(['32,768-token window', '4,096-token window, too small', 'window unknown', '']);
  });

  it('a worker waiting on a sign-in inside Briefy says so, never that it is not installed', () => {
    const said = 'w is not signed in inside Briefy — /login signs it in';
    expect(opts(picker(tab('worker'), frontList({ worker: 'v:big', by: 'signed out', said })))[1]).toMatch(/✔\s+w is not signed in inside Briefy — \/login signs it in$/u);
  });

  // The row says the daemon's own reason (`harness/roles.ts reasonOf`), the one `/role` prints: a table of its own here
  // said "never the worker's model" of a reviewer that `/role` said reviews itself.
  it('says the reason the daemon sent for a role, word for word, and its rule only where an older daemon sent none', () => {
    const base = frontList({ worker: 'v:big', by: 'measured in this repo', said: 'it has finished the most work here' });
    const itself = 'the same model as the worker, so it reviews itself — /role reviewer <model> names another';
    const reviewer = (said?: string): FrontListResult => ({ ...base, roles: base.roles.map((r) => (r.role === 'reviewer' ? { role: r.role, model: r.model, by: 'follows the model you chose', why: r.why, front: r.front, ...(said === undefined ? {} : { said }) } : r)) });
    expect(opts(picker(tab('worker'), base))[1]).toMatch(/✔\s+it has finished the most work here$/u);
    expect(opts(picker(tab('reviewer'), reviewer('never the writer\'s model')))[1]).toMatch(/✔\s+never the writer's model$/u);
    // Past the row's width it goes on under itself, whole (`dialog.ts options`).
    expect(picker(tab('reviewer'), reviewer(itself)).lines.join(' ').replace(/\s+/gu, ' ')).toContain(itself);
    expect(opts(picker(tab('reviewer'), reviewer()))[1]).toMatch(/✔\s+follows the model you chose$/u);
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
    expect(opts(picker(tab('worker'), fronts))[1]).toContain('you chose it');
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

describe('the keys of the tabs', () => {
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

describe('Codex for tasks, beside its chat row', () => {
  const plan = { billing: 'plan' as const, plan: 'ChatGPT' };
  const row = (id: string, short: string) => ({ id, model: short, short, mark: '', quota: 'plan' as const, priced: false, selected: false });
  const CHATS = [
    { ...row('acme:cli', 'Acme · installed CLI'), login: { signedIn: true, billing: 'plan' as const, plan: 'Max' } },
    { ...row('codex-native-thread:cli', 'Codex · installed CLI'), selected: true, login: { signedIn: true, ...plan } },
  ];
  const onRow = (front: string, model: string) => (['worker', 'reviewer'] as const).map((role) => ({ role, model, front, by: 'chosen for this role', why: '', said: 'you chose it' }));
  const waiting = list({ fronts: [...CHATS, { ...row('codex-thread:cli', 'Codex'), taskOnly: 'sign-in', login: { signedIn: false, ...plan } }], roles: onRow('acme:cli', 'acme') });
  const ready = (front: string, model: string) => list({ fronts: [...CHATS, { ...row('codex-thread:cli', 'Codex'), taskOnly: 'ready', paid: 'ChatGPT', login: { signedIn: true, ...plan } }, { ...row('codex-thread:gpt-b', 'gpt-b'), taskOnly: 'ready', paid: 'ChatGPT' }], roles: onRow(front, model) });
  const rows = (role: Role, fronts: FrontListResult): readonly string[] => picker(tab(role), fronts).lines.map((l) => l.trim().replace(/\s+/gu, ' '));
  const enter = (role: Role, fronts: FrontListResult, pick: number): readonly Command[] => pickerKey(keyContext({ fronts, key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, picking: true, pickFor: tab(role), pick } }));

  it.each(['worker', 'reviewer'] as const)('says on the %s tab that it needs a sign-in, and Enter on it signs in', (role) => {
    expect(rows(role, waiting).slice(0, 3)).toEqual(['installed CLIs', '❯ 1. Acme ✔ Max plan · you chose it', '2. Codex needs a ChatGPT sign-in to run tasks · ↵ signs in']);
    expect(enter(role, waiting, 2)).toEqual([{ type: 'line', text: '/chatgpt sign in' }]);
  });

  it.each(['worker', 'reviewer'] as const)('is a row to pick on the %s tab once signed in, its models listed and the one it runs on ticked', (role) => {
    expect(enter(role, ready('acme:cli', 'acme'), 2)).toEqual([{ type: 'pick', index: 2, role }]);
    expect(searchedPicker(ready('acme:cli', 'acme'), 'gpt-b', role).indexes).toEqual([3]);
    const on = rows(role, ready('codex-thread:gpt-b', 'codex:gpt-b'));
    expect(on.slice(0, 6)).toEqual(['installed CLIs', '1. Acme Max plan', '2. Codex ChatGPT plan', '', 'Codex models · ChatGPT', '❯ 3. gpt-b ✔ you chose it']);
  });

  it('says which installed CLIs answer the chat only on the tabs of the roles that run tasks, on a line no key or click takes', () => {
    const cli = (id: string, name: string) => ({ ...row(id, `${name} · installed CLI`), login: { signedIn: null, billing: null, plan: null } });
    const withClis = (...more: readonly ReturnType<typeof cli>[]): FrontListResult => ({ ...waiting, fronts: [...waiting.fronts, ...more] });
    const both = withClis(cli('acp:cursor', 'Cursor'), cli('acp:copilot', 'Copilot'));
    for (const role of ['worker', 'reviewer'] as const) {
      const at = picker(tab(role), both).lines.findIndex((l) => l.trim() === 'Cursor and Copilot answer the chat only');
      expect([at >= 0, pickerModal(tab(role), both)?.picks?.[at]]).toEqual([true, null]);
      expect(rows(role, both).filter((l) => /^(?:❯ )?\d\./u.test(l)).map((l) => l.replace(/^❯ /u, '').slice(0, 7))).toEqual(['1. Acme', '2. Code']);
      expect(enter(role, both, 0)).toEqual([{ type: 'pick', index: 0, role }]);
      expect(rows(role, withClis(cli('acp:cursor', 'Cursor'))).join('\n')).toContain('Cursor answers the chat only');
      expect(rows(role, waiting).join('\n')).not.toContain('the chat only');
    }
    expect(rows('front', both).join('\n')).not.toContain('the chat only');
  });

  it('is never a row of the chat, in its list, a search or a name typed after a command', () => {
    for (const fronts of [waiting, ready('codex-thread:gpt-b', 'codex:gpt-b')]) {
      expect(rows('front', fronts).slice(0, 4)).toEqual(['installed CLIs', '1. Acme Max plan', '❯ 2. Codex ✔ ChatGPT plan', '']);
      expect(searchedPicker(fronts, 'codex', 'front').indexes).toEqual([1]);
    }
    expect(knownIn({ rows: [], fronts: ready('acme:cli', 'acme') }).models?.('gpt-b')).toBe(false);
  });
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

it('lists the models of the agent CLI you chat on under its name, and no other agent’s', () => {
  const row = (id: string, short: string, selected = false) => ({ id, model: short, short, mark: '', quota: 'plan' as const, priced: false, selected });
  const login = { signedIn: null, billing: null, plan: null };
  const fronts = list({ fronts: [{ ...row('acp:cursor', 'Cursor · installed CLI'), login }, { ...row('acp:copilot', 'Copilot · installed CLI'), login }, row('acp:cursor:fast-1', 'fast-1', true), row('acp:cursor:deep:2', 'deep:2'), row('acp:copilot:other-3', 'other-3')] });
  const drawn = (role: number) => picker(role, fronts).lines.map((l) => l.trim().replace(/\s+/gu, ' '));
  expect(drawn(0).slice(3, 7)).toEqual(['', 'Cursor models', '❯ 3. fast-1 ✔', '4. deep:2']);
  expect(drawn(0).join()).not.toContain('other-3');
  expect(drawn(tab('worker')).join()).not.toContain('fast-1');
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
