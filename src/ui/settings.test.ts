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
import { pastedInto, SETTINGS_OPEN, settingsBack } from './settings-keys.js';
import { found, rowsOf, type SettingsInput } from './settings-model.js';
import { SETTINGS_DEMO, settingsDialog } from './screens/settings-dialog.js';
import { widthOf } from './paint/model.js';
import { inkOf } from './theme.js';
import { wideIn } from './screens/cockpit-dialog.js';
import { dialogRule, QUIET } from '../harness/settings-handlers.js';
import { settingsSetParams, type SettingsView } from '../core/rpc.js';
import { limitOfRule } from '../core/limits.js';
import { liftOf } from '../memory/rules.js';
import { readOwnWords } from '../memory/own-words.js';
import { PLAN_CHAT_SETUP } from '../providers/logins.js';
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
/** The demo with a tester running (`/tests on`): the picker shows the tester's tab again. */
const testsOn = (s: SettingsInput): SettingsInput => ({ ...s, view: s.view === null ? null : { ...s.view, tests: 'on' } });
const settled = (at: Partial<At>): Command => ({ type: 'patch', patch: { settings: { ...SETTINGS_OPEN, ...at } } });
const quietly = (line: string): Command => ({ type: 'call', method: 'settings.set', params: { line } });

it('opens search with the words delivered in the same terminal read as the slash', () => {
  expect(press({ input: '/budget' })).toContainEqual(settled({ search: 'budget', row: 0 }));
});
const WORK_EFFORT = { row: rowsOf(TABS[0]).findIndex((r) => r.id === 'effort') };
const TASKS_HERE = { row: rowsOf(TABS[0]).findIndex((r) => r.id === 'here') };
/** What each typed row is given to keep in these tests: a ceiling, a branch, a server. */
const SAMPLE: Readonly<Record<string, string>> = { here: '8', goal: '8', day: '8', 'rules-into': 'dev', 'native-codex-stop': '85', endpoints: 'box http://localhost:1/v1' };
const typedLines = (ids?: readonly string[]): readonly string[] =>
  TABS.flatMap(rowsOf).flatMap((r) => (r.kind === 'typed' && (ids === undefined || ids.includes(r.id)) ? [r.rule(SAMPLE[r.id] ?? '', SETTINGS_DEMO) ?? `no rule for ${r.id}`] : []));
/** Every row of every tab: where it stands, the row, and its name for a failing check. */
const eachRow = (check: (at: { readonly tab: number; readonly row: number }, row: ReturnType<typeof rowsOf>[number], name: string) => void): void => {
  for (const [tab, t] of TABS.entries()) rowsOf(t).forEach((row, i) => { check({ tab, row: i }, row, `${t.name}/${row.id}`); });
};
/** Where a row stands: its tab and its place on it. */
const rowAt = (tab: string, id: string): { readonly tab: number; readonly row: number } => ({ tab: tabNamed(tab), row: rowsOf(TABS[tabNamed(tab)]).findIndex((r) => r.id === id) });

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
  /** The plan-chat row and where it is, and the demo's settings with `patch` over what the daemon answered. */
  const planChatRow = () => {
    const at = rowAt('models', 'plan-chat');
    return { at, row: rowsOf(TABS[at.tab])[at.row] };
  };
  const answered = (patch: Partial<SettingsView>): SettingsInput => ({ ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, ...patch } });

  it('uses the existing row and /settings for plan chat, reflecting the daemon’s on/off choice', () => {
    const { at, row } = planChatRow();
    const on = answered({ planChat: true });
    expect(row?.kind === 'choice' ? [row.current(SETTINGS_DEMO), row.current(on)] : []).toEqual(['off', 'on']);
    expect(press({ at, key: { return: true } })).toEqual([quietly('/settings plan-chat on')]);
    expect(press({ at, key: { return: true }, s: on })).toEqual([quietly('/settings plan-chat off')]);
  });

  it('says the plan-chat switch has no effect while own calls are on, and what each word means once they are off', () => {
    const { row } = planChatRow();
    const own = (calls: 'on' | 'off'): SettingsInput => answered({ ownCallsInWorkers: calls === 'on' });
    const means = (word: string, s: SettingsInput): string => (row?.kind === 'choice' ? row.means(word, s) : '');
    // The default way: the chat is the installed CLI on its own login, so neither word offers anything.
    expect([means('on', own('on')), means('off', own('on'))]).toEqual(Array(2).fill('No effect now: your installed CLI is the chat, on its own sign-in.'));
    expect([means('on', own('off')), means('off', own('off'))]).toEqual(['on: plan models are offered for chat', 'off: add your API key with /key, or choose another available chat model']);
  });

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
    expect(press({ at: WORK_EFFORT, key: { rightArrow: true } })).toEqual([quietly('/effort high')]);
    expect(press({ at: WORK_EFFORT, key: { leftArrow: true } })).toEqual([quietly('/effort low')]);
    const max = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, effort: 'max' } };
    expect(press({ at: WORK_EFFORT, key: { rightArrow: true }, s: max })).toEqual([]);
  });

  it('↵ steps a choice round; the mode moves by the dial\'s own two commands', () => {
    const max = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, effort: 'max' } };
    expect(press({ at: WORK_EFFORT, key: { return: true }, s: max })).toEqual([quietly('/effort low')]);
    expect(press({ key: { rightArrow: true } })).toEqual([{ type: 'patch', patch: { profile: 'full-auto' } }, { type: 'call', method: 'profile.set', params: { profile: 'full-auto' } }]);
  });

  it('↵ on a model opens the one list of models there is, on that role', () => {
    const models = tabNamed('models');
    const worker = rowsOf(TABS[models]).findIndex((r) => r.id === 'model:worker');
    // The worker's tab as the picker draws it: second under `/tests off` (the demo's), third once a tester runs (task row 61).
    expect(press({ at: { tab: models, row: worker }, key: { return: true }, s: { ...SETTINGS_DEMO, fronts: frontList() } })).toEqual([{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 1 } }]);
    expect(press({ at: { tab: models, row: worker }, key: { return: true }, s: testsOn({ ...SETTINGS_DEMO, fronts: frontList() }) })).toEqual([{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 2 } }]);
    // An empty list opens nothing: a picker with no row is drawn nowhere and holds Esc (task row 55).
    const [said, ...more] = press({ at: { tab: models, row: worker }, key: { return: true }, s: { ...SETTINGS_DEMO, fronts: { ...frontList(), fronts: [] } } });
    expect(more).toEqual([]);
    expect(said?.type === 'say' ? said.text : '').toContain('no model to pick');
  });

  it('the tester\'s row under `/tests off` says no tester runs, and ↵ says how to bring it back (task row 61)', () => {
    const models = tabNamed('models');
    const tester = rowsOf(TABS[models]).find((r) => r.id === 'model:tester');
    const at = { tab: models, row: rowsOf(TABS[models]).findIndex((r) => r.id === 'model:tester') };
    const s = { ...SETTINGS_DEMO, fronts: frontList() };
    expect(tester?.kind === 'go' ? tester.shown(s).text : '').toBe('off');
    const [said, ...more] = press({ at, key: { return: true }, s });
    expect(more).toEqual([]);
    expect(said?.type === 'say' ? said.text : '').toContain('/tests auto');
    expect(press({ at, key: { return: true }, s: testsOn(s) })).toEqual([{ type: 'patch', patch: { picking: true, pick: -1, pickFor: 1 } }]);
  });

  // 2026-11-26: `/own-calls` switches back to the old way while that still exists — a switch-over control, not a setting.
  it('the models tab names the roles and has no row for `/own-calls`, which the daemon still takes quietly', () => {
    expect(TABS.flatMap(rowsOf).map((r) => r.id)).not.toContain('own-calls');
    const dialog = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, tab: tabNamed('models') }, 120);
    const body = dialog.cells.map((cells) => cells.map((c) => c.text).join('')).join('\n');
    expect(body).toContain('Chat model');
    expect(body).toContain('Worker model');
    expect(body).toContain('Reviewer model');
    expect(body).not.toContain('supervisor');
    expect(body).not.toContain('own calls');
    expect(QUIET.has('/own-calls')).toBe(true);
  });

  it('⌥N takes the row\'s Nth choice — what a click on that choice presses', () => {
    expect(press({ at: WORK_EFFORT, key: { meta: true }, input: '1' })).toEqual([quietly('/effort low')]);
  });

  // 2026-12-12 (the owner: settings "extremely vague"): a choice says its default, one set to another wears • after its
  // name, and `r` puts it back; how full-auto sends work to GitHub, once only `/github`, is a row of its own.
  it('says each choice’s default, marks a changed one, and `r` puts it back; Send to GitHub is a row', () => {
    const drawn = (s: SettingsInput, id: string): string => {
      const m = settingsDialog(s, { ...SETTINGS_OPEN, ...rowAt('work', id) }, 120);
      return [...m.cells, ...(m.pinned ?? [])].map((cells) => cells.map((c) => c.text).join('')).join('\n');
    };
    const high = answered({ effort: 'high' });
    expect(drawn(SETTINGS_DEMO, 'effort')).toContain('medium: quick where small, careful where big (default)');
    expect(drawn(SETTINGS_DEMO, 'effort')).toMatch(/❯ Effort {2}/u);
    expect(drawn(high, 'effort')).toMatch(/❯ Effort •/u);
    expect(drawn(high, 'effort')).toContain('· default: medium · r resets');
    expect(press({ at: WORK_EFFORT, input: 'r', s: high })).toEqual([quietly('/effort medium')]);
    expect(press({ at: WORK_EFFORT, input: 'r' })).toEqual([]);
    const github = rowAt('work', 'publish');
    expect(drawn(SETTINGS_DEMO, 'publish')).toContain('ask: a card asks once, before the first push (default)');
    expect(press({ at: github, key: { rightArrow: true } })).toEqual([quietly('/github pr')]);
    expect(press({ at: github, input: 'r', s: answered({ publishing: 'merge' }) })).toEqual([quietly('/github ask')]);
  });

  it('connection setup keeps Settings underneath and opens the connection manager', () => {
    const connections = tabNamed('connections');
    const linear = rowsOf(TABS[connections]).findIndex((r) => r.id === 'linear');
    expect(press({ at: { tab: connections, row: linear }, key: { return: true } })).toEqual([{ type: 'line', text: '/linear' }]);
  });

  it('masked logins are counted, never shown, and ↵ lists them the way /drive keys does', () => {
    const connections = tabNamed('connections');
    const masked = rowsOf(TABS[connections]).findIndex((r) => r.id === 'masked');
    const row = rowsOf(TABS[connections])[masked];
    if (row?.kind !== 'go') throw new Error('no masked-logins row on the connections tab');
    const holding = (n: number): SettingsInput => ({ ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, maskedLogins: n } });
    expect([row.shown(holding(0)).text, row.shown(holding(2)).text]).toEqual(['none in use', '2 in use']);
    expect(press({ at: { tab: connections, row: masked }, key: { return: true } })).toEqual([{ type: 'line', text: '/drive keys' }]);
  });
});

describe('the help under the list', () => {
  const words = (text: string): string => text.replaceAll('`', '').replace(/\s+/gu, ' ').trim();
  const secondOf = (row: ReturnType<typeof rowsOf>[number], s: SettingsInput): string => {
    if (row.kind === 'choice') return row.means(row.current(s), s);
    return row.kind === 'typed' ? row.more : row.more(s);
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
      });
    }
  });
});

describe('a ceiling: typed, kept as the rule that sets it', () => {
  it('↵ starts it; digits and a point type; anything else does nothing; ↵ keeps it as your rule', () => {
    expect(press({ at: TASKS_HERE, key: { return: true } })).toEqual([settled({ ...TASKS_HERE, input: '' })]);
    expect(press({ at: { ...TASKS_HERE, input: '1' }, input: '2' })).toEqual([settled({ ...TASKS_HERE, input: '12' })]);
    expect(press({ at: { ...TASKS_HERE, input: '1' }, input: 'x' })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '12' }, key: { backspace: true } })).toEqual([settled({ ...TASKS_HERE, input: '1' })]);
    // Kept in place, never a turn in the chat (task row 97): the engine sends it and says the answer on the row.
    expect(press({ at: { ...TASKS_HERE, input: '3' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'here', line: '# run at most 3 workers here' }]);
    // Nought waits, the help saying what it wants; nothing typed lets the typing go.
    expect(press({ at: { ...TASKS_HERE, input: '0' }, key: { return: true } })).toEqual([]);
    expect(press({ at: { ...TASKS_HERE, input: '' }, key: { return: true } })).toEqual([settled({ ...TASKS_HERE, input: null })]);
  });

  it('every rule a ceiling becomes is one the dialog keeps, with no model, and the limits read', () => {
    const lines = typedLines(['here', 'goal', 'day']);
    expect(lines).toEqual(['# run at most 8 workers here', 'spend up to $8 per planned work', 'spend up to $8 a day']);
    for (const line of lines) expect(dialogRule(line)).toBe(true);
    expect(limitOfRule('run at most 8 workers here')).toEqual({ here: 8 });
    expect(lines.slice(1).map(liftOf)).toEqual([{ kind: 'spend', usd: 8, per: 'goal' }, { kind: 'spend', usd: 8, per: 'day' }]);
    expect(lines.slice(1).map(readOwnWords)).toEqual([
      [{ text: 'spend up to $8 per planned work', strength: 'permit' }],
      [{ text: 'spend up to $8 a day', strength: 'permit' }],
    ]);
    const at = rowAt('work', 'goal');
    expect(press({ at: { ...at, input: '8' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'goal', line: 'spend up to $8 per planned work' }]);
    const m = settingsDialog(SETTINGS_DEMO, { ...SETTINGS_OPEN, ...at, input: '8' }, 120);
    const text = [...m.cells, ...(m.pinned ?? [])].map((r) => r.map((c) => c.text).join('')).join('\n');
    expect(text).toContain('Planned work budget');
    expect(text).toContain('The most one piece of planned work may cost');
    expect(text).toContain('↵ keeps “spend up to $8 per planned work”');
  });
});

// The owner, 2026-10-10 (task row 127): "it should show composer inside the modal and not take a user to briefy composer".
describe('a branch and a server: typed in the row, never left in the composer', () => {
  const lines = (s: SettingsInput, at: Partial<At>): string => {
    const m = settingsDialog(s, { ...SETTINGS_OPEN, ...at }, 120);
    return [...m.cells, ...(m.pinned ?? [])].map((cells) => cells.map((c) => c.text).join('')).join('\n');
  };

  it('merge into: ↵ types in the row; a space does not fit a branch; ↵ keeps the rule where the rule in force holds', () => {
    const into = rowAt('rules', 'rules-into');
    expect(press({ at: into, key: { return: true } })).toEqual([settled({ ...into, input: '' })]);
    expect(press({ at: { ...into, input: 'de' }, input: 'v' })).toEqual([settled({ ...into, input: 'dev' })]);
    // A fast run the terminal sent in one read is typed whole, as a key at a time would be.
    expect(press({ at: { ...into, input: '' }, input: 'dev' })).toEqual([settled({ ...into, input: 'dev' })]);
    expect(press({ at: { ...into, input: 'dev' }, input: ' ' })).toEqual([]);
    expect(press({ at: { ...into, input: 'dev' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'rules-into', line: 'always merge into dev' }]);
    const here: SettingsInput = { ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, rules: { ...SETTINGS_DEMO.view.rules, held: [{ kind: 'into', value: 'main', id: 7, where: 'here' }] } } };
    expect(press({ at: { ...into, input: 'dev' }, key: { return: true }, s: here })).toEqual([{ type: 'settings-keep', row: 'rules-into', line: 'always merge into dev in this project' }]);
    expect(lines(SETTINGS_DEMO, { ...into, input: 'dev' })).toContain('↵ keeps “always merge into dev”');
  });

  it('model servers: ↵ waits until the words are a server, saying what it wants; then adds it quietly', () => {
    const servers = rowAt('models', 'endpoints');
    expect(press({ at: { ...servers, input: 'box' }, key: { return: true } })).toEqual([]);
    expect(lines(SETTINGS_DEMO, { ...servers, input: 'box' })).toContain('Type a name, its address');
    expect(press({ at: { ...servers, input: 'box http://localhost:1/v1 MY_KEY' }, key: { return: true } })).toEqual([{ type: 'settings-keep', row: 'endpoints', line: '/model add box http://localhost:1/v1 MY_KEY' }]);
    // A key typed where its variable's name goes is never sent, so never written down.
    expect(press({ at: { ...servers, input: 'box http://localhost:1/v1 sk-live-123' }, key: { return: true } })).toEqual([]);
    expect(lines(SETTINGS_DEMO, servers)).toContain('↵ add one');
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
    expect(lines(SETTINGS_DEMO, { ...into, row: into.row + 1, said })).not.toContain(said.text);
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
    expect(found(TABS, 'rev').map((f) => f.row.id)).toEqual(['prs', 'review', 'model:reviewer']);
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
    const chosen = rows.flatMap((r) => (r.kind === 'choice' ? r.choices.flatMap((x) => r.choose(x.word, SETTINGS_DEMO)) : [])).flatMap((c) => (c.type === 'call' && c.method === 'settings.set' ? [settingsSetParams.parse(c.params).line] : []));
    const lines = [...chosen, ...typedLines()];
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(QUIET.has(line.split(' ')[0] ?? '') || dialogRule(line) || /^\/forget m\d+$/u.test(line), line).toBe(true);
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
    if (updates?.kind !== 'fact') throw new Error('no updates row on the about tab');
    expect(updates.shown(at({ checkedAt: 0, latest: '0.1.0' })).text).toBe('not checked yet');
    expect(updates.shown(at({ checkedAt: 1, latest: '' })).text).toBe('no release found');
    expect(updates.shown(at({ checkedAt: 1, latest: '0.1.0' })).text).toBe('up to date');
    expect(updates.shown(at({ checkedAt: 1, latest: '0.2.0' })).text).toBe('0.2.0 is out');
    expect(updates.more(at({ checkedAt: 1, latest: '0.2.0' }))).toContain('`briefy doctor`');
    expect(updates.shown(at({ checks: false })).text).toBe('check off');
    expect(updates.more(at({ checks: false }))).toContain('turns it on');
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

describe('/settings, typed', () => {
  const ctx: LineContext = { question: null, attached: null, busy: false, fronts: null, selected: null, rows: [], answering: null, choice: 0, cardHidden: null, cockpit: emptyCockpit, diffPin: 'auto' };
  it('opens the dialog — on the tab named, or searching for any other word', () => {
    expect(routeLine('/settings', ctx)).toEqual({ go: 'open', id: '', opens: { settings: SETTINGS_OPEN } });
    expect(routeLine('/settings models', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, tab: tabNamed('models') } });
    expect(routeLine('/settings fast mode', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'fast mode' } });
    expect(routeLine('/settings plan-chat on', ctx)).toEqual({ go: 'turn', id: '' });
    expect(routeLine('/settings plan-chat off', ctx)).toEqual({ go: 'turn', id: '' });
    // The keep-or-move answer is the daemon's to keep too; a bare `chat` is still a word searched for.
    expect(['/settings chat keep', '/settings chat move'].map((line) => routeLine(line, ctx))).toEqual(Array(2).fill({ go: 'turn', id: '' }));
    expect(routeLine('/settings chat', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'chat' } });
    // A feature turned on or off is the daemon's to keep as well (`core/features.ts`); its bare word is still a search.
    expect(['/settings films off', '/settings phone on', '/settings files off'].map((line) => routeLine(line, ctx))).toEqual(Array(3).fill({ go: 'turn', id: '' }));
    expect(routeLine('/settings phone', ctx).opens).toEqual({ settings: { ...SETTINGS_OPEN, search: 'phone' } });
  });
});
