// The settings dialog's keys and rows (2026-10-01), pressed through the router a person's keys go through: one key per
// job on every row, ↵ the one act the row names, Esc giving up what is typed before it gives up the dialog — and the
// promise that no row is a second way to change a setting: every quiet line is one the daemon's door takes, and
// every ceiling is a rule in the grammar that sets it.
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { frontList } from '../evals/frame-fixture.js';
import { routeKey, type Command, type KeyContext, type KeyFlags } from './keymap.js';
import { routeLine, type LineContext } from './derive.js';
import { emptyCockpit } from './cockpit-tree.js';
import { TABS, tabNamed } from './settings-rows.js';
import { changesSaid, pastedInto, SETTINGS_OPEN, settingsBack } from './settings-keys.js';
import { found, rowsOf, shown, thirdLine, type SettingsInput } from './settings-model.js';
import { pressFor } from './pointer-dialog.js';
import { SETTINGS_DEMO, settingsDialog } from './screens/settings-dialog.js';
import { widthOf } from './paint/model.js';
import { inkOf } from './theme.js';
import { wideIn } from './screens/cockpit-dialog.js';
import { QUIET } from '../harness/settings-handlers.js';
import { settingsSetParams, type SettingsKeep, type SettingsView } from '../core/rpc.js';
import { ownWorkParams } from '../core/setting.js';
import { PLAN_CHAT_NAME, PLAN_CHAT_SETUP } from '../providers/logins.js';
import { stand } from '../engine/loop-fixture.js';
import { compose, renderGrid } from '../engine/grid.js';
import { planFrame } from './screens/frame.js';
import { stamper } from './screen-fixture.js';

type At = NonNullable<KeyContext['ui']['settings']>;

/** One key pressed at the dialog, open at `at`, reading `s`. */
const press = (o: { readonly at?: Partial<At>; readonly key?: Partial<KeyFlags>; readonly input?: string; readonly s?: SettingsInput } = {}): Command[] => {
  const base = keyContext();
  return routeKey(keyContext({ ui: { ...base.ui, settings: { ...SETTINGS_OPEN, ...o.at } }, input: o.input ?? '', key: { ...NO_KEYS, ...o.key }, settings: o.s ?? SETTINGS_DEMO }));
};
const settled = (at: Partial<At>): Command => ({ type: 'patch', patch: { settings: { ...SETTINGS_OPEN, ...at } } });
const quietly = (line: string): Command => ({ type: 'call', method: 'settings.set', params: { line } });
/** What a key does beyond the note the dialog keeps of a change, for the line it says as it closes. */
const acts = (cmds: readonly Command[]): readonly Command[] => cmds.filter((c) => !(c.type === 'patch' && 'settings' in c.patch));

it('opens search with the words delivered in the same terminal read as the slash', () => {
  expect(press({ input: '/budget' })).toContainEqual(settled({ search: 'budget', row: 0 }));
});
const WORK_EFFORT = { row: rowsOf(TABS[0]).findIndex((r) => r.id === 'effort') };
const TASKS_HERE = { row: rowsOf(TABS[0]).findIndex((r) => r.id === 'here') };
/** What each typed row is given to keep in these tests: a ceiling, a branch, a server. */
const SAMPLE: Readonly<Record<string, string>> = { here: '4', workers: '4', goal: '8', day: '8', 'rules-into': 'dev', 'native-codex-stop': '85', endpoints: 'box http://localhost:1/v1' };
const typedKeeps = (ids?: readonly string[]): readonly SettingsKeep[] =>
  TABS.flatMap(rowsOf).flatMap((r) => (r.kind === 'typed' && (ids === undefined || ids.includes(r.id)) ? [r.rule(SAMPLE[r.id] ?? '', SETTINGS_DEMO) ?? { line: `no rule for ${r.id}` }] : []));
/** Every row of every tab: where it stands, the row, and its name for a failing check. */
const eachRow = (check: (at: { readonly tab: number; readonly row: number }, row: ReturnType<typeof rowsOf>[number], name: string) => void): void => {
  // The rows on screen with the demo's setup, where the bar can stand: a row shown only elsewhere is checked there.
  for (const [tab, t] of TABS.entries()) rowsOf(t).filter(shown(SETTINGS_DEMO)).forEach((row, i) => { check({ tab, row: i }, row, `${t.name}/${row.id}`); });
};
/** Where a row stands: its tab and its place among the rows on screen for `s`. */
const rowAt = (tab: string, id: string, s: SettingsInput = SETTINGS_DEMO): { readonly tab: number; readonly row: number } => ({ tab: tabNamed(tab), row: rowsOf(TABS[tabNamed(tab)]).filter(shown(s)).findIndex((r) => r.id === id) });
/** The dialog's text with the bar at a row: its rows and what is pinned under them. */
const dialogText = (s: SettingsInput, at: Partial<At>): string => {
  const m = settingsDialog(s, { ...SETTINGS_OPEN, ...at }, 120);
  return [...m.cells, ...(m.pinned ?? [])].map((cells) => cells.map((c) => c.text).join('')).join('\n');
};

describe('moving: the rows, the tabs', () => {
  it('↑↓ walk the rows and stop at the ends; tab and ⇧tab go round the tabs', () => {
    expect(press({ key: { downArrow: true } })).toEqual([settled({ row: 1 })]);
    expect(press({ key: { upArrow: true } })).toEqual([settled({ row: 0 })]);
    expect(press({ key: { tab: true } })).toEqual([settled({ tab: 1 })]);
    expect(press({ key: { tab: true, shift: true } })).toEqual([settled({ tab: TABS.length - 1 })]);
  });

  it('⇧⇥ is the dialog\'s previous tab, never the dial underneath it', () => {
    expect(press({ key: { tab: true, shift: true } }).some((c) => c.type === 'patch' && 'profile' in c.patch)).toBe(false);
  });
});

describe('changing: ←→ along a row, ↵ the row\'s one act', () => {
  /** The demo's settings with `patch` over what the daemon answered. */
  const answered = (patch: Partial<SettingsView>): SettingsInput => ({ ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, ...patch } });

  it.each([80, 120])('draws the plan-only setup and policy quote in a real client frame at %i columns', (cols) => {
    const size = { cols, rows: 40 };
    const { s } = stand({ size });
    s.patch({ motion: false, diffPin: 'off', cockpit: { ...s.state().ui.cockpit, front: true } });
    const event = stamper();
    s.event(event({ type: 'turn.started', turnId: 'setup', kind: 'chat', input: 'hello' }));
    s.event(event({ type: 'turn.delta', turnId: 'setup', text: PLAN_CHAT_SETUP }));
    s.event(event({ type: 'turn.done', turnId: 'setup', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0 }));
    const text = renderGrid(compose(planFrame(s.frame()), { ...size, ground: '' })).join(' ').replace(/[│┃]/gu, ' ').replace(/\s+/gu, ' ');
    expect(text).toContain('add your API key with /key');
    expect(text).toContain('/settings models');
    expect(text).toContain('plan credentials on behalf of their users.');
  });

  it('←→ run the command a typed line runs, quietly, and stop at the row\'s ends', () => {
    expect(acts(press({ at: WORK_EFFORT, key: { rightArrow: true } }))).toEqual([quietly('/effort high')]);
    expect(acts(press({ at: WORK_EFFORT, key: { leftArrow: true } }))).toEqual([quietly('/effort low')]);
    const max = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, effort: 'max' } };
    expect(press({ at: WORK_EFFORT, key: { rightArrow: true }, s: max })).toEqual([]);
  });

  it('↵ steps a choice round; the mode moves by the dial\'s own two commands', () => {
    const max = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, effort: 'max' } };
    expect(acts(press({ at: WORK_EFFORT, key: { return: true }, s: max }))).toEqual([quietly('/effort own')]);
    expect(acts(press({ key: { rightArrow: true } }))).toEqual([{ type: 'patch', patch: { profile: 'full-auto' } }, { type: 'call', method: 'profile.set', params: { profile: 'full-auto' } }]);
  });

  it('↵ on a model opens the one list of models there is, on that role', () => {
    const models = tabNamed('models');
    const worker = rowsOf(TABS[models]).findIndex((r) => r.id === 'model:worker');
    // The worker's tab as the picker draws it: second.
    expect(press({ at: { tab: models, row: worker }, key: { return: true }, s: { ...SETTINGS_DEMO, fronts: frontList() } })).toEqual([{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 1 } }]);
    // An empty list opens nothing: a picker with no row is drawn nowhere and holds Esc (task row 55).
    const [said, ...more] = press({ at: { tab: models, row: worker }, key: { return: true }, s: { ...SETTINGS_DEMO, fronts: { ...frontList(), fronts: [] } } });
    expect(more).toEqual([]);
    expect(said?.type === 'say' ? said.text : '').toContain('no model to pick');
  });

  // 2026-12-12 (Codex: an unavailable row says why): the reviewer under `/review off`.
  it('a role that does nothing now is unavailable, says why, and ↵ does nothing there', () => {
    const models = tabNamed('models');
    const role = (id: string) => ({ row: rowsOf(TABS[models]).find((r) => r.id === id), at: { tab: models, row: rowsOf(TABS[models]).findIndex((r) => r.id === id) } });
    const reviewer = role('model:reviewer');
    const off = answered({ review: 'off' });
    expect(reviewer.row?.kind === 'go' ? [reviewer.row.shown({ ...off, fronts: frontList() }).text, reviewer.row.more(off)] : []).toEqual(['unavailable', 'Unavailable: Review finished tasks is off (Work tab)']);
  });

  // 2026-11-26: `/own-calls` was a switch-over control, not a setting; wave 7 took the switch out.
  it('the models tab names the roles and has no row for own calls, nor a quiet `/own-calls`', () => {
    expect(TABS.flatMap(rowsOf).map((r) => r.id)).not.toContain('own-calls');
    const dialog = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, tab: tabNamed('models') }, 120);
    const body = dialog.cells.map((cells) => cells.map((c) => c.text).join('')).join('\n');
    expect(body).toContain('Chat model');
    expect(body).toContain('Worker model');
    expect(body).toContain('Reviewer model');
    expect(body).not.toContain('supervisor');
    expect(body).not.toContain('own calls');
    expect(QUIET.has('/own-calls')).toBe(false);
  });

  it('⌥N takes the row\'s Nth choice — what a click on that choice presses', () => {
    expect(acts(press({ at: WORK_EFFORT, key: { meta: true }, input: '2' }))).toEqual([quietly('/effort low')]);
  });

  // 2026-12-12 (the owner: settings "extremely vague"): a choice says its default, one set to another wears • after its
  // name, and `r` puts it back; how full-auto sends work to GitHub, once only `/github`, is a row of its own.
  it('says each choice’s default, marks a changed one, and `r` puts it back; Send to GitHub is a row', () => {
    const drawn = (s: SettingsInput, id: string): string => dialogText(s, rowAt('work', id));
    // No effort is the default: Briefy passes none, and each CLI keeps the level its own settings give.
    const own = answered({ effort: 'own' }), high = answered({ effort: 'high' });
    expect(drawn(own, 'effort')).toContain('own: none chosen · each CLI keeps the level its own settings give');
    expect(drawn(own, 'effort')).toContain('Default: own · applies to the next step and message');
    expect(drawn(own, 'effort')).not.toContain('r resets');
    expect(drawn(own, 'effort')).toMatch(/❯ Effort {2}/u);
    expect(drawn(high, 'effort')).toMatch(/❯ Effort •/u);
    expect(drawn(high, 'effort')).toContain('high: deeper reasoning');
    expect(drawn(high, 'effort')).toContain('Default: own · applies to the next step and message · r resets');
    expect(acts(press({ at: WORK_EFFORT, input: 'r', s: high }))).toEqual([quietly('/effort own')]);
    expect(press({ at: WORK_EFFORT, input: 'r', s: own })).toEqual([]);
    const github = rowAt('work', 'publish');
    expect(drawn(SETTINGS_DEMO, 'publish')).toContain('ask: a card asks once, before the first push');
    expect(drawn(SETTINGS_DEMO, 'publish')).toContain('Default: ask · applies to the next finished task');
    expect(acts(press({ at: github, key: { rightArrow: true } }))).toEqual([quietly('/github pr')]);
    expect(acts(press({ at: github, input: 'r', s: answered({ publishing: 'merge' }) }))).toEqual([quietly('/github ask')]);
  });

  it('connection setup keeps Settings underneath and opens the connection manager', () => {
    const connections = tabNamed('connections');
    const linear = rowsOf(TABS[connections]).findIndex((r) => r.id === 'linear');
    expect(press({ at: { tab: connections, row: linear }, key: { return: true } })).toEqual([{ type: 'line', text: '/linear' }]);
  });

  it('lists each registered phone with the key that removes it, and none where none is', () => {
    const s = answered({ phones: [{ keyId: 'k1', name: 'Pocket', at: Date.UTC(2026, 0, 2) }, { keyId: 'k2', name: 'Tablet', at: 0 }] }), at = rowAt('connections', 'phone-2', s);
    expect(dialogText(SETTINGS_DEMO, { tab: tabNamed('connections') })).not.toContain('Answering phone');
    expect(dialogText(s, at)).toMatch(/Answering phone 1 .*Pocket.*since 2026-01-02[\s\S]*Answering phone 2 .*Tablet/u);
    expect(press({ at, key: { return: true }, s })).toEqual([{ type: 'call', method: 'phone.remove', params: { keyId: 'k2' } }]);
  });

  // 2026-12-12 (the owner: "we can remove some which users wont need"): rows a user never needs are gone — each still a
  // command — and rows that act only in one setup are on screen only there.
  it('has no row a user never needs, and shows a row only where it can act', () => {
    const ids = TABS.flatMap(rowsOf).map((r) => r.id);
    for (const gone of ['learn', 'plans', 'boost', 'masked', 'signins', 'terminal']) expect(ids, gone).not.toContain(gone);
    const body = (s: SettingsInput): string => settingsDialog(s, { ...SETTINGS_OPEN, tab: tabNamed('models') }, 120).cells.map((cells) => cells.map((c) => c.text).join('')).join('\n');
    const own = answered({ nativeCodex: { enabled: true, stopAt: null, noticeChoice: 'keep-going', command: '', usage: null } });
    expect(body(SETTINGS_DEMO)).not.toMatch(/Weekly stop|Codex use this week|At 85%/u);
    expect(body(SETTINGS_DEMO)).not.toContain(PLAN_CHAT_NAME);
    expect(body(own)).toMatch(/Weekly stop[\s\S]*Codex use this week[\s\S]*At 85% of the week +keep going/u);
    // The bar walks only the rows on screen: the last row of the tab is Codex sign-in with the shared sign-in.
    expect(press({ at: { tab: tabNamed('models'), row: 6 }, key: { downArrow: true } })).toEqual([settled({ tab: tabNamed('models'), row: 6 })]);
  });

  // 2026-12-12: rows that said what was not so — on while held off, green while doing nothing, a card nobody gets.
  it('says what is really so: held off, off, no team, no sandbox, and which browser without asking', () => {
    const row = (tab: string, id: string) => rowsOf(TABS[tabNamed(tab)]).find((r) => r.id === id);
    const motion = row('look', 'motion');
    const still: SettingsInput = { ...SETTINGS_DEMO, still: 'BRIEFY_MOTION=off was set when Briefy started' };
    if (motion?.kind !== 'choice') throw new Error('no animations row');
    expect([motion.current(still), motion.means('on', still), thirdLine(motion, still)]).toEqual(['off', 'off: BRIEFY_MOTION=off was set when Briefy started', 'Default: on · applies at once']);
    expect(press({ at: rowAt('look', 'motion'), key: { rightArrow: true }, s: still })).toEqual([]);
    const shownOf = (tab: string, id: string, s: SettingsInput): string => ((r) => (r !== undefined && r.kind !== 'choice' ? r.shown(s).text : ''))(row(tab, id));
    expect(shownOf('connections', 'phone', answered({ relay: true, off: ['phone'] }))).toBe('○ off');
    expect([false, true].map((phone) => shownOf('connections', 'phone', { ...answered({ relay: true }), relay: true, phone }))).toEqual(['● answering', '● a phone is connected']);
    expect(shownOf('connections', 'linear', answered({ linear: { connected: true, team: '' } }))).toBe('● connected · no team');
    expect(shownOf('about', 'sandbox', { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, about: { ...SETTINGS_DEMO.view.about, jail: 'off' } } })).toBe('○ off · BRIEFY_JAIL=off was set when Briefy started');
    const door = row('connections', 'door');
    expect(door?.kind === 'choice' ? [door.current(SETTINGS_DEMO), door.choices[0]?.label, door.choose('auto', SETTINGS_DEMO)] : []).toEqual(['auto', 'automatic', [quietly('/browser always off')]]);
  });

  it('sets where your own work runs by its own call, for the project that keeps its own, and only in your own terminal', () => {
    const at = rowAt('work', 'own-work'), held = (ownWork: Partial<SettingsView['ownWork']>): SettingsInput => answered({ ownWork: { held: null, sets: true, chat: '', ...ownWork } });
    const sets = (params: { readonly own: string | null; readonly here: boolean }): Command => ({ type: 'call', method: 'ownwork.set', params });
    const mine = held({ held: { value: 'sandbox', here: true } }), elsewhere = held({ held: { value: 'open', here: false }, sets: false });
    // From the strictest on: one step never goes past a looser value to reach a stricter one.
    expect(acts(press({ at, key: { rightArrow: true } }))).toEqual([sets({ own: 'open', here: false })]);
    expect(acts(press({ at, key: { leftArrow: true } }))).toEqual([sets({ own: 'sandbox', here: false })]);
    expect(acts(press({ at, key: { rightArrow: true }, s: mine }))).toEqual([sets({ own: null, here: true })]);
    expect(acts(press({ at, key: { return: true }, s: held({ held: { value: 'open', here: true } }) }))).toEqual([sets({ own: 'sandbox', here: true })]);
    expect(dialogText(SETTINGS_DEMO, at)).toContain('default: no sandbox, where nothing else is set');
    expect(dialogText(mine, at)).toContain('sandbox: your chat lines, tasks and tabs run in it · this project');
    expect(press({ at, key: { rightArrow: true }, s: elsewhere })).toEqual([]);
    expect(dialogText(elsewhere, at)).toContain('no sandbox: set in Briefy’s own terminal on this machine');
    const own = rowsOf(TABS[tabNamed('work')]).find((r) => r.id === 'own-work'), more = own?.kind === 'choice' && typeof own.details === 'function' ? own.details(held({ chat: 'Copilot' })) : '';
    expect(more).toContain('this chat runs its commands as you in Copilot; the switch does not change that');
  });

  it('sets the context size for every project, and names what wins over it instead of claiming it', () => {
    const at = rowAt('work', 'context-size'), sets = (size: number | null): Command => ({ type: 'call', method: 'settings.set', params: { setting: { contextSize: size }, here: false } });
    const set = (wins: string): SettingsInput => answered({ contextSize: { tokens: 200_000, wins } });
    expect(acts(press({ at, key: { rightArrow: true } }))).toEqual([sets(200_000)]);
    expect(acts(press({ at, key: { rightArrow: true }, s: set('') }))).toEqual([sets(100_000)]);
    expect(acts(press({ at, key: { leftArrow: true }, s: set('') }))).toEqual([sets(null)]);
    expect(dialogText(set(''), at)).toContain('compact a conversation near 200k tokens');
    expect(dialogText(set('your settings win'), at)).toContain('200k: your settings win');
    expect(dialogText(set('your settings win'), at)).not.toContain('near 200k');
  });

  it('goes on setting this project’s own for as long as it is open, though the project keeps none after the first press', () => {
    const at = rowAt('work', 'own-work'), every = (value: 'sandbox' | 'open' | null): SettingsView['ownWork']['held'] => (value === null ? null : { value, here: false });
    const clicked = (open: Partial<At>, tab: string): Partial<At> => {
      const base = keyContext(), c = keyContext({ ui: { ...base.ui, settings: { ...SETTINGS_OPEN, ...open } }, settings: SETTINGS_DEMO });
      return pressFor(c, { id: 'settings', hit: { kind: 'section', index: tabNamed(tab) } }, { modal: null })?.set?.settings ?? {};
    };
    /** Each key pressed, or tab clicked, in the dialog the one before left, read with what the daemon then holds; `every`: what every project is set to. */
    const pressed = (first: 'sandbox' | 'open', keys: readonly (Partial<KeyFlags> | string)[], all: 'sandbox' | 'open' | null): { readonly set: readonly Command[]; readonly said: readonly string[] } => {
      let open: Partial<At> = at, own: 'sandbox' | 'open' | null = first;
      const set: Command[] = [], said: string[] = [];
      for (const key of keys) {
        if (typeof key === 'string') { open = clicked(open, key); continue; }
        const s = answered({ ownWork: { held: own === null ? every(all) : { value: own, here: true }, sets: true, chat: '' } }), now = { ...s, ui: { ...s.ui, settings: { ...SETTINGS_OPEN, ...open } } };
        said.push(dialogText(now, open));
        for (const c of press({ at: open, key, s: now })) {
          if (c.type === 'patch' && 'settings' in c.patch) open = c.patch.settings ?? open;
          else set.push(c);
          if (c.type === 'call' && c.method === 'ownwork.set') own = ownWorkParams.parse(c.params).own;
        }
      }
      return { set, said };
    };
    const here = (own: 'sandbox' | 'open' | null): Command => ({ type: 'call', method: 'ownwork.set', params: { own, here: true } });
    const undone = pressed('open', [{ leftArrow: true }, { rightArrow: true }], null);
    expect(undone.set).toEqual([here(null), here('open')]);
    expect(undone.said[1]).toContain('default: this project follows what every project is set to');
    const round = pressed('sandbox', [{ return: true }, { return: true }, { return: true }], 'open');
    expect(round.set).toEqual([here(null), here('open'), here('sandbox')]);
    expect(round.said[1]).toContain('default: this project follows what every project is set to');
    expect(round.said[2]).toContain('· this project');
    // Another tab clicked and this one again, then down to the row.
    const back = pressed('sandbox', [{ return: true }, 'models', 'work', ...Array.from({ length: at.row }, () => ({ downArrow: true })), { return: true }], null);
    expect(back.set).toEqual([here(null), here('open')]);
  });

  it('keeps what changed, and for which project, when a row is then typed in', () => {
    const set = { 'Your own work': { from: 'sandbox', to: 'default', here: true } };
    expect(press({ at: { ...TASKS_HERE, set }, key: { return: true } })).toEqual([settled({ ...TASKS_HERE, set, input: '' })]);
  });

  it('says once, as it closes, what changed — each row from where it was first, nothing for a row changed back', () => {
    const [, note] = press({ at: WORK_EFFORT, key: { rightArrow: true } });
    const set = note?.type === 'patch' ? note.patch.settings?.set : undefined;
    expect(set).toEqual({ Effort: { from: 'medium', to: 'high' } });
    expect(changesSaid({ ...SETTINGS_OPEN, set: { Effort: { from: 'medium', to: 'high' }, Mode: { from: 'auto-edits', to: 'full-auto' } } })).toBe('Set Effort to high · Set Mode to full-auto');
    expect(changesSaid({ ...SETTINGS_OPEN, set: { Effort: { from: 'medium', to: 'medium' } } })).toBe('');
    const closed = routeKey(keyContext({ ui: { ...keyContext().ui, settings: { ...SETTINGS_OPEN, set: { Effort: { from: 'medium', to: 'high' } } } }, key: { ...NO_KEYS, escape: true }, settings: SETTINGS_DEMO }));
    expect(closed).toEqual([{ type: 'patch', patch: { settings: null } }, { type: 'say', text: 'Set Effort to high' }]);
  });
});

describe('the help under the list', () => {
  const words = (text: string): string => text.replaceAll('`', '').replace(/\s+/gu, ' ').trim();
  const secondOf = (row: ReturnType<typeof rowsOf>[number], s: SettingsInput): string => {
    if (row.kind === 'choice') return row.means(row.current(s), s);
    return row.more(s);
  };
  // …and on the rules tab with a rule of yours held for each row too (task row 97): where it holds and how it is taken
  // back made the line two rows long, and the help above it a third and fourth.
  const held = (where: 'here' | 'everywhere'): SettingsInput => ({
    ...SETTINGS_DEMO,
    view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, rules: { fresh: 'everywhere', here: true, held: (['fresh', 'coauthor', 'into', 'way'] as const).map((kind) => ({ kind, value: { fresh: 'everywhere', coauthor: 'on', into: 'release/2026-10', way: 'merge' }[kind], id: 1234, where })) } },
  });
  it('says every row\'s help and its second line whole — nothing cut off at the three rows it has', () => {
    for (const s of [SETTINGS_DEMO, held('here'), held('everywhere')]) {
      eachRow((at, row, name) => {
        const lines = (settingsDialog(s, { ...SETTINGS_OPEN, ...at }, 120).pinned ?? []).map((cells) => cells.map((c) => c.text).join(''));
        const rule = lines.findIndex((l) => l.includes('╌╌'));
        const said = words(lines.slice(rule + 1, rule + 4).join(' '));
        expect(said, name).toContain(words(row.help));
        expect(said, name).toContain(words(secondOf(row, s)));
        expect(said, name).toContain(words(thirdLine(row, s)));
      });
    }
  });

  // Each of the three lines is one line on the widest box (2026-12-12): a choice's every meaning, and its third line
  // with the key back to the default after it.
  it('fits each row\'s help, every choice\'s meaning and its default line on one line', () => {
    const ROOM = 71;
    eachRow((_at, row, name) => {
      expect(widthOf(row.help), name).toBeLessThanOrEqual(ROOM);
      if (row.kind !== 'choice') return;
      for (const x of row.choices) expect(widthOf(row.means(x.word, SETTINGS_DEMO)), `${name}/${x.word}`).toBeLessThanOrEqual(ROOM);
      // The longest it gets: with the reset it offers once the row is changed, which the demo's effort already is.
      const third = thirdLine(row, SETTINGS_DEMO);
      expect(widthOf(third.endsWith('r resets') ? third : `${third} · r resets`), name).toBeLessThanOrEqual(ROOM);
    });
  });
});

describe('the co-author line', () => {
  const on = (out?: 'attribution' | 'identity'): SettingsInput => ({
    ...SETTINGS_DEMO,
    view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, rules: { fresh: 'here', here: true, held: [{ kind: 'coauthor', value: 'on', where: 'everywhere' }], ...(out === undefined ? {} : { coauthorOut: out }) } },
  });
  const at = rowAt('rules', 'rules-coauthor');
  /** The ink of the row's `allow`, with the bar on another row. */
  const allowInk = (s: SettingsInput): unknown => settingsDialog(s, { ...SETTINGS_OPEN, tab: at.tab }, 120).cells.flat().find((x) => x.text === ' allow ')?.ink;

  it('says Briefy’s own line goes in, and says so on the row where the project’s file keeps it out', () => {
    expect(dialogText(on(), at)).toContain('allow: commits carry Briefy’s line');
    expect(dialogText(on(), at)).not.toContain('not in this project');
    expect(allowInk(on())).toEqual(inkOf('green'));
    for (const out of ['attribution', 'identity'] as const) {
      const lines = dialogText(on(out), at).split('\n');
      expect(lines.find((l) => l.includes('Co-author line'))).toContain('not in this project');
      expect(lines.find((l) => l.includes('allow: not'))).toContain(`.briefy.json`);
      expect(allowInk(on(out))).not.toEqual(inkOf('green'));
    }
  });

  it('can still be changed where the project’s file keeps it out: the setting holds for other projects', () => {
    expect(acts(press({ at, key: { rightArrow: true }, s: on('attribution') }))).toEqual([{ type: 'call', method: 'settings.set', params: { setting: { coauthor: 'off' }, here: false } }]);
  });
});

describe('a ceiling: typed, kept as the rule that sets it', () => {
  it('↵ starts it; digits and a point type; anything else does nothing; ↵ keeps it as your rule', () => {
    expect(press({ at: TASKS_HERE, key: { return: true } })).toEqual([settled({ ...TASKS_HERE, input: '' })]);
    expect(press({ at: { ...TASKS_HERE, input: '1' }, input: '2' })).toEqual([settled({ ...TASKS_HERE, input: '12' })]);
    expect(press({ at: { ...TASKS_HERE, input: '1' }, input: 'x' })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '12' }, key: { backspace: true } })).toEqual([settled({ ...TASKS_HERE, input: '1' })]);
    // Kept in place, never a turn in the chat (task row 97): the engine sends it and says the answer on the row.
    expect(press({ at: { ...TASKS_HERE, input: '3' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'here', keep: { setting: { here: 3 }, here: true } }]);
    // A count is whole, from 1 to the limit for all projects: a point does not type, nought and 7 wait.
    expect(press({ at: { ...TASKS_HERE, input: '3' }, input: '.' })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '0' }, key: { return: true } })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '7' }, key: { return: true } })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '' }, key: { return: true } })).toEqual([settled({ ...TASKS_HERE, input: null })]);
  });

  it('says where the default count comes from, which is this machine and no fixed number', () => {
    expect(dialogText(SETTINGS_DEMO, rowAt('work', 'here'))).toContain('Default: the limit for all projects · applies when the next task starts');
    expect(dialogText(SETTINGS_DEMO, rowAt('work', 'workers'))).toContain('Default: what this machine can hold · applies when the next task starts');
  });

  it('every count and ceiling a row takes is kept as a setting, with no sentence to read', () => {
    expect(typedKeeps(['here', 'workers'])).toEqual([{ setting: { here: 4 }, here: true }, { setting: { workers: 4 }, here: false }]);
    expect(typedKeeps(['goal', 'day'])).toEqual([{ setting: { goalUsd: 8 }, here: false }, { setting: { dayUsd: 8 }, here: false }]);
    const at = rowAt('work', 'goal');
    expect(press({ at: { ...at, input: '8' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'goal', keep: { setting: { goalUsd: 8 }, here: false } }]);
    const m = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, ...at, input: '8' }, 120);
    const text = [...m.cells, ...(m.pinned ?? [])].map((r) => r.map((c) => c.text).join('')).join('\n');
    expect(text).toContain('Planned work budget');
    expect(text).toContain('Caps what one piece of planned work may spend');
    expect(text).toContain('↵ keeps “8”');
  });
});

// The owner, 2026-10-10 (task row 127): "it should show composer inside the modal and not take a user to briefy composer".
describe('a branch and a server: typed in the row, never left in the composer', () => {
  it('target branch: ↵ types in the row; a space does not fit a branch; ↵ keeps it for this project; blank takes it back', () => {
    const into = rowAt('rules', 'rules-into');
    expect(press({ at: into, key: { return: true } })).toEqual([settled({ ...into, input: '' })]);
    expect(press({ at: { ...into, input: 'de' }, input: 'v' })).toEqual([settled({ ...into, input: 'dev' })]);
    // A fast run the terminal sent in one read is typed whole, as a key at a time would be.
    expect(press({ at: { ...into, input: '' }, input: 'dev' })).toEqual([settled({ ...into, input: 'dev' })]);
    expect(press({ at: { ...into, input: 'dev' }, input: ' ' })).toEqual([]);
    expect(press({ at: { ...into, input: 'dev' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'rules-into', keep: { setting: { into: 'dev' }, here: true } }]);
    const here: SettingsInput = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, rules: { ...SETTINGS_DEMO.view.rules, held: [{ kind: 'into', value: 'main', where: 'here' }] } } };
    expect(press({ at: { ...into, input: 'dev' }, key: { return: true }, s: here })).toEqual([{ type: 'settings-keep', row: 'rules-into', keep: { setting: { into: 'dev' }, here: true } }]);
    expect(dialogText(SETTINGS_DEMO, { ...into, input: 'dev' })).toContain('↵ keeps “dev”');
    // Blank with no setting lets the typing go; blank with one takes it back, so the checkout's branch is used again.
    expect(press({ at: { ...into, input: '' }, key: { return: true } })).toEqual([settled({ ...into, input: null })]);
    expect(press({ at: { ...into, input: '' }, key: { return: true }, s: here })).toEqual([{ type: 'settings-keep', row: 'rules-into', keep: { setting: { into: null }, here: true } }]);
  });

  it('model servers: ↵ waits until the words are a server, saying what it wants; then adds it quietly', () => {
    const servers = rowAt('models', 'endpoints');
    expect(press({ at: { ...servers, input: 'box' }, key: { return: true } })).toEqual([]);
    expect(dialogText(SETTINGS_DEMO, { ...servers, input: 'box' })).toContain('Type a name, its address');
    expect(press({ at: { ...servers, input: 'box http://localhost:1/v1 MY_KEY' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'endpoints', keep: { line: '/model add box http://localhost:1/v1 MY_KEY' } }]);
    // A key typed where its variable's name goes is never sent, so never written down.
    expect(press({ at: { ...servers, input: 'box http://localhost:1/v1 sk-live-123' }, key: { return: true } })).toEqual([]);
    expect(dialogText(SETTINGS_DEMO, servers)).toContain('↵ add one');
  });

  it('no row of any tab leaves a line in the composer', () => {
    eachRow((at, _row, name) => {
      const sent = press({ at, key: { return: true }, s: { ...SETTINGS_DEMO, fronts: frontList() } });
      expect(sent.some((c) => c.type === 'edit'), name).toBe(false);
    });
  });

  it('the daemon\'s answer stands first under the list on its row — red where it refused — and only there', () => {
    const into = rowAt('rules', 'rules-into');
    const said = { row: 'rules-into', text: 'no branch named nope in this repo', bad: true };
    const m = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, ...into, input: 'nope', said }, 120);
    const pinned = m.pinned ?? [];
    const at = pinned.findIndex((cells) => cells.map((c) => c.text).join('').includes(said.text));
    expect(at).toBeGreaterThan(0);
    expect(pinned[at]?.some((c) => c.text.includes('no branch') && c.ink === inkOf('red'))).toBe(true);
    expect(dialogText(SETTINGS_DEMO, { ...into, row: into.row + 1, said })).not.toContain(said.text);
  });

  it('a paste into a typed row takes what fits it: a ceiling\'s digits out of `$20`, a server\'s whole line', () => {
    expect(pastedInto({ ...SETTINGS_OPEN, ...rowAt('work', 'goal'), input: '' }, '$20').input).toBe('20');
    expect(pastedInto({ ...SETTINGS_OPEN, ...rowAt('models', 'endpoints'), input: '' }, ' box  http://h:1/v1 ').input).toBe('box http://h:1/v1');
  });
});

describe('search, and Esc', () => {
  it('/ opens a search over every tab; letters type into it; backspace on nothing gives it up', () => {
    expect(press({ input: '/' })).toEqual([settled({ search: '' })]);
    expect(press({ at: { search: 're' }, input: 'v' })).toEqual([settled({ search: 'rev' })]);
    expect(press({ at: { search: '' }, key: { backspace: true } })).toEqual([settled({ search: null })]);
    expect(found(TABS, 'paper').map((f) => f.row.id)).toEqual(['theme']);
    // Every word a row uses: a review is its own rows', the theme is previewed.
    expect(found(TABS, 'rev').map((f) => f.row.id)).toEqual(['prs', 'review', 'model:reviewer', 'theme']);
  });

  it('Esc gives up the typing, then the search, then the dialog', () => {
    expect(settingsBack({ ...SETTINGS_OPEN, input: '4', search: 'x' })).toEqual({ ...SETTINGS_OPEN, search: 'x' });
    expect(settingsBack({ ...SETTINGS_OPEN, search: 'x', row: 2 })).toEqual(SETTINGS_OPEN);
    expect(settingsBack(SETTINGS_OPEN)).toBeNull();
    expect(press({ at: { search: 'x' }, key: { escape: true } })).toEqual([settled({})]);
    expect(press({ key: { escape: true } })).toEqual([{ type: 'patch', patch: { settings: null } }]);
  });
});

describe('no row is a second way to change a setting', () => {
  it('every quiet line a choice or a ceiling runs is one the daemon\'s door takes, and every row has its own id', () => {
    const rows = TABS.flatMap(rowsOf);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const chosen = rows.flatMap((r) => (r.kind === 'choice' ? r.choices.flatMap((x) => r.choose(x.word, SETTINGS_DEMO)) : [])).flatMap((c) => (c.type === 'call' && c.method === 'settings.set' ? [settingsSetParams.parse(c.params)] : []));
    const keeps = [...chosen, ...typedKeeps().map((k) => settingsSetParams.parse(k))];
    expect(keeps.filter((k) => 'setting' in k).length).toBeGreaterThan(0);
    for (const k of keeps) if ('line' in k) expect(QUIET.has(k.line.split(' ')[0] ?? '') || /^\/forget m\d+$/u.test(k.line), k.line).toBe(true);
  });
});

// The owner, 2026-10-08 (task row 97): "some texts are getting cut" — about › your CLIs ended in `gemini…`.
/** About's `your CLIs` row drawn on `drives`, `wide` columns: the dialog, its lines, where the row starts, its first three lines. */
const drivesRow = (drives: SettingsView['drives'], wide: number) => {
  const s: SettingsInput = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, drives } };
  const m = settingsDialog(s, { ...SETTINGS_OPEN, tab: tabNamed('about') }, wide);
  const lines = m.cells.map((cells) => cells.map((c) => c.text).join(''));
  const at = lines.findIndex((l) => l.includes('Your CLIs'));
  return { m, lines, at, said: lines.slice(at, at + 3).join(' ') };
};

describe('a value longer than its row', () => {
  it('goes on under itself in the value column, whole items to a line, never cut', () => {
    const drives = ['Gemini CLI', 'Codex', 'opencode', 'aider', 'cursor-agent'].map((name) => ({ name, login: 'ready' as const }));
    const { m, lines, at, said } = drivesRow(drives, 120);
    for (const d of drives) expect(said).toContain(`${d.name} ready`);
    expect(said).not.toContain('…');
    const column = lines[at]?.indexOf('Gemini CLI') ?? -1;
    expect(lines[at + 1]?.search(/\S/u)).toBe(column);
    // Each line is the row's own: a press on any of them walks the bar there.
    expect(m.picks?.[at + 1]).toBe(m.picks?.[at]);
  });
});

// Task row 111: Codex's sign-in is Briefy's OK on your plan — "signs in first" read as signed out to someone signed in to it.
describe('your CLIs: where each stands', () => {
  it('a sign-in that is Briefy’s OK on a plan asks your OK; its own login signs in first; a key is needed', () => {
    const { said } = drivesRow([{ name: 'Codex', login: 'signs-in', plan: 'your ChatGPT plan' }, { name: 'Kimi', login: 'signs-in' }, { name: 'Gemini', login: 'key' }], 160);
    for (const item of ['Codex needs your OK', 'Kimi signs in first', 'Gemini needs a key']) expect(said).toContain(item);
  });
});

describe('about: only what a check answered', () => {
  const at = (about: Partial<SettingsView['about']>): SettingsInput => ({ ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, about: { ...SETTINGS_DEMO.view.about, ...about } } });
  it('says "up to date" only once a check has answered, and its hint follows the state it names', () => {
    const updates = rowsOf(TABS[tabNamed('about')]).find((r) => r.id === 'updates');
    if (updates?.kind !== 'choice') throw new Error('no updates row on the about tab');
    expect(thirdLine(updates, at({ checkedAt: 0, latest: '0.1.0' }))).toBe('Default: automatic · not checked yet');
    expect(thirdLine(updates, at({ checkedAt: 1, latest: '' }))).toBe('Default: automatic · no release found');
    expect(thirdLine(updates, at({ checkedAt: 1, latest: '0.1.0' }))).toBe('Default: automatic · up to date');
    expect(thirdLine(updates, at({ checkedAt: 1, latest: '0.2.0', auto: false }))).toBe('Default: automatic · 0.2.0 is out · r resets');
    // One row for the check and the install: each word is `/update <word>`, kept by the daemon.
    expect([at({}), at({ auto: false }), at({ checks: false })].map((s) => updates.current(s))).toEqual(['automatic', 'notify', 'off']);
    expect(updates.choices.map((x) => updates.choose(x.word, SETTINGS_DEMO))).toEqual(['automatic', 'notify', 'off'].map((w) => [quietly(`/update ${w}`)]));
  });
});

describe('on a narrow screen', () => {
  it('every tab keeps its chip: the longest name is cut with … until the row fits, and a wide screen cuts none', () => {
    const narrow = settingsDialog(SETTINGS_DEMO, SETTINGS_OPEN, 40).sections ?? [];
    expect(narrow).toHaveLength(TABS.length);
    expect(narrow.some((name) => name.endsWith('…'))).toBe(true);
    expect(1 + narrow.reduce((n, name) => n + widthOf(name) + 3, 0)).toBeLessThanOrEqual(40);
    expect(settingsDialog(SETTINGS_DEMO, SETTINGS_OPEN, 120).sections).toEqual(TABS.map((t) => t.name));
  });

  it('cuts nothing silently: long help ends in …, a detail goes whole or not at all, the preview keeps whole marks', () => {
    const PHONE = wideIn(50);
    const text = (rows: readonly (readonly { readonly text: string }[])[] | undefined): readonly string[] => (rows ?? []).map((cells) => cells.map((c) => c.text).join('').trimEnd());
    const on = (tab: string, id: string, wide: number): { readonly help: readonly string[]; readonly list: readonly string[] } => {
      const m = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, tab: tabNamed(tab), row: rowsOf(TABS[tabNamed(tab)]).findIndex((r) => r.id === id) }, wide);
      return { help: text(m.pinned).filter((l) => l.trim() !== ''), list: text(m.cells) };
    };
    expect(on('work', 'effort', PHONE).help.at(-1)).toMatch(/…$/u);
    expect(on('work', 'effort', 120).help.at(-1)).not.toMatch(/…$/u);
    expect(on('about', 'daemon', PHONE).list.find((l) => l.includes('answering'))).not.toMatch(/\bup\b/u);
    expect(on('about', 'daemon', 120).list.find((l) => l.includes('answering'))).toMatch(/\bup\b/u);
    expect(on('look', 'theme', PHONE).list.find((l) => l.includes('Preview'))).not.toMatch(/blo(?!cked)/u);
    expect(on('look', 'theme', 120).list.find((l) => l.includes('Preview'))).toContain('idle');
  });
});

// 2026-12-12: the look tab's "This window" rows reset on every move to another project and every reconnect.
it('keeps the "This window" switches across a move to another project and a reconnect', () => {
  const { s } = stand({ size: { cols: 80, rows: 24 } });
  s.patch({ motion: false, details: true, mouse: false, wheelRows: 5 });
  const switches = (): readonly unknown[] => [s.state().ui.motion, s.state().ui.details, s.state().ui.mouse, s.state().ui.wheelRows];
  // The first is a move to another project, the second a reconnect to the same one.
  for (const repo of ['/other', '/other']) {
    s.reattach({ ...s.props, repo });
    expect(switches()).toEqual([false, true, false, 5]);
  }
});

describe('/settings, typed', () => {
  const ctx: LineContext = { question: null, attached: null, busy: false, fronts: null, selected: null, rows: [], answering: null, choice: 0, cardHidden: null, cockpit: emptyCockpit, diffPin: 'auto' };
  it('opens the dialog — on the tab named, or searching for any other word', () => {
    expect(routeLine('/settings', ctx)).toEqual({ go: 'open', id: '', opens: { settings: SETTINGS_OPEN } });
    expect(routeLine('/settings models', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, tab: tabNamed('models') } });
    expect(routeLine('/settings fast mode', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'fast mode' } });
    expect(routeLine('/settings plan-chat on', ctx)).toEqual({ go: 'turn', id: '' });
    expect(routeLine('/settings plan-chat off', ctx)).toEqual({ go: 'turn', id: '' });
    expect(routeLine('/settings own-work sandbox', ctx)).toEqual({ go: 'turn', id: '' });
    // The keep-or-move answer is the daemon's to keep too; a bare `chat` is still a word searched for.
    expect(['/settings chat keep', '/settings chat move'].map((line) => routeLine(line, ctx))).toEqual(Array(2).fill({ go: 'turn', id: '' }));
    expect(routeLine('/settings chat', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'chat' } });
    // A feature turned on or off is the daemon's to keep as well (`core/features.ts`); its bare word is still a search.
    expect(['/settings phone on', '/settings files off'].map((line) => routeLine(line, ctx))).toEqual(Array(2).fill({ go: 'turn', id: '' }));
    expect(routeLine('/settings phone', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'phone' } });
  });
});
