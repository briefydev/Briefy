// The daemon's half of the settings dialog (2026-10-01): what `settings.get` reads, what `/settings` says on a client
// with no dialogs, `/marks` kept in the config, the fast-mode answer changed after its card, and the dialog's quiet
// door — the same command table as a typed line, no turn on the bus, and `settings.changed` after every move (R29).
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { join } from 'node:path';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { bootScripted, quietWorker } from '../evals/kit.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { ownWorkSaid } from '../core/own-work.js';
import { readConfig, writeConfig } from '../core/config.js';
import { repoKey } from '../core/same-path.js';
import type { Stamped } from '../core/events.js';
import type { FleetStatus } from './limits.js';
import { readSettings, type ViewDeps } from './settings-view.js';
import { settingsView } from '../core/rpc.js';
import { chatSaid, marksSaid, planChatSaid, settingsText } from './settings-said.js';
import { chatChoice, liveConfig } from './choices.js';
import { PLAN_CHAT_NAME, isPlanChat } from '../providers/logins.js';
import { KEYS } from '../providers/keys.js';
import { planRecord } from '../providers/openai-fixture.js';
import { settingsHandlers } from './settings-handlers.js';
import { fastSetter } from './effort-dial.js';
import { EFFORT_SAID, effortLine, fastWordOf } from './effort.js';
import { offlineFront, turnText } from './fixture.js';
import type { Config } from '../core/config.js';
import { startBackends } from '../browser/backend.js';
import { startUpdatePill } from '../clients/update-pill.js';
import { paths } from '../core/paths.js';
import { holdSettings } from '../core/setting.js';
import { asTheme, DEFAULT_THEME, marksOf } from '../core/theme.js';
import { NO_AUTH, NO_DOORS, SCRIPTED_MACHINE } from '../evals/scripted.js';
import type { Command } from '../ui/keymap.js';
import { SETTINGS_DEMO } from '../ui/screens/settings-dialog.js';
import { kept, rowsOf, valueSaid, type SettingRow, type SettingsInput } from '../ui/settings-model.js';
import { TABS } from '../ui/settings-rows.js';
import { attachRepo, bootShared, type BootOptions, type Booted } from './boot.js';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

const FLEET: FleetStatus = { wip: { taken: 0, waiting: 0, limit: DEFAULT_LIMITS.workers }, reviews: { taken: 0, waiting: 0, limit: DEFAULT_LIMITS.workers }, view: { limits: DEFAULT_LIMITS, asked: DEFAULT_LIMITS.workers, holds: 8, note: '', settings: {} }, quota: '' };

/** A config file written with these fields, and the deps a view is read with. */
const viewOn = async (fields: Record<string, unknown>, doors: readonly string[] = []): Promise<ViewDeps & { readonly config: string }> => {
  const dir = await tempDir();
  const config = join(dir, 'config.json');
  await writeFile(config, JSON.stringify(fields));
  return { cwd: dir, config, chat: '', store: { hasDoor: (name) => doors.includes(name), loginOrigins: () => ['https://shop.example'] }, tasks: { effort: () => 'low', reviewMode: () => 'off', suggestMode: () => 'on' }, fleet: () => FLEET };
};

describe('settings.get — every setting the client does not hold, for its folder', () => {
  it('reads the config file afresh, keys the folder\'s fields by the folder, and says a door is connected', async () => {
    const d = await viewOn({}, ['linear']);
    const folder = repoKey(d.cwd);
    await writeFile(d.config, JSON.stringify({ prReviews: [folder], publishing: { [folder]: 'merge' }, fastMode: 'yes', marks: 'symbols', browser: { always: 'extension' }, learn: { idle: true }, linearTeams: { [folder]: 'ENG' }, slack: { user: 'U1' }, relay: { url: 'https://relay.example', daemonToken: 'secret-daemon-token', phoneToken: 'secret-phone-token' }, context: [{ name: 'code', url: 'http://index' }] }));
    const v = await readSettings(d);
    expect(v).toMatchObject({ effort: 'low', review: 'off', prReviews: true, publishing: 'merge', fast: 'yes', marks: 'symbols', browser: 'extension', learn: { idle: true, decisions: false } });
    expect(v).toMatchObject({ linear: { connected: true, team: 'ENG' }, slack: { connected: false, paired: true }, relay: true, context: ['code'], logins: ['https://shop.example'] });
    expect(v.limits).toEqual({ goalUsd: DEFAULT_LIMITS.goalUsd, dayUsd: DEFAULT_LIMITS.dayUsd, workers: DEFAULT_LIMITS.workers, here: DEFAULT_LIMITS.here, holds: 8 });
    // The security floor: the relay's two tokens are in the file, and neither is in the answer.
    expect(JSON.stringify(v)).not.toMatch(/secret-(daemon|phone)-token/u);
  });

  it('reads a file that says nothing as every default, and a word it does not know as the default', async () => {
    const v = await readSettings(await viewOn({ marks: 'sparkles' }));
    expect(v).toMatchObject({ planChat: false, prReviews: false, publishing: 'ask', fast: '', marks: 'dots', browser: '', relay: false, context: [], linear: { connected: false, team: '' }, maskedLogins: 0 });
  });
});

describe('settings.get — answered from memory while the file is the one held', () => {
  it('reads a write from another process or a person, and answers what a settings write kept', async () => {
    const d = await viewOn({ marks: 'symbols', fastMode: 'yes' });
    expect(await readSettings(d)).toMatchObject({ marks: 'symbols', fast: 'yes' });
    // Another process wrote the file, as `briefy pair` and `briefy relay` do: the next read answers it.
    await writeFile(d.config, JSON.stringify({ marks: 'dots', fastMode: 'no' }));
    expect(await readSettings(d)).toMatchObject({ marks: 'dots', fast: 'no' });
    // A write through `writeConfig` is what moves the memory: the next read answers it.
    expect(await marksSaid(['symbols'], d.config)).toEqual({ ok: true, value: 'marks symbols' });
    expect(await readSettings(d)).toMatchObject({ marks: 'symbols', fast: 'no' });
  });

  it('holds no default it fell back on: a broken file repaired, or a missing one made, is answered', async () => {
    const d = await viewOn({ marks: 'symbols' });
    await writeFile(d.config, 'not json');
    expect(await readSettings(d)).toMatchObject({ marks: 'dots' });
    await writeFile(d.config, JSON.stringify({ marks: 'symbols', fastMode: 'yes' }));
    expect(await readSettings(d)).toMatchObject({ marks: 'symbols', fast: 'yes' });
    await rm(d.config);
    expect(await readSettings(d)).toMatchObject({ marks: 'dots', fast: '' });
    await writeFile(d.config, JSON.stringify({ marks: 'symbols' }));
    expect(await readSettings(d)).toMatchObject({ marks: 'symbols' });
  });
});

describe('/settings as text, for a client with no dialogs', () => {
  it('shows the single plan-chat setting off, on after a durable change, and on for an earlier plan choice', async () => {
    const d = await viewOn({});
    const shared = liveConfig(await readConfig(d.config), async (patch) => {
      const saved = await writeConfig(d.config, patch);
      if (!saved.ok) throw new Error(saved.error);
    });
    const plan = chatChoice(shared).plan;
    expect(settingsText(await readSettings(d), { folder: d.cwd, mode: 'manual', theme: 'clay' })).toContain(`${PLAN_CHAT_NAME} off`);
    expect(await planChatSaid(plan, ['on'])).toEqual(ok(`${PLAN_CHAT_NAME} on`));
    expect((await readSettings(d)).planChat).toBe(true);
    expect(settingsText(await readSettings(d), { folder: d.cwd, mode: 'manual', theme: 'clay' })).toContain(`${PLAN_CHAT_NAME} on`);
    expect(await planChatSaid(plan, ['off'])).toEqual(ok(`${PLAN_CHAT_NAME} off`));
    expect((await readSettings(d)).planChat).toBe(false);
    const planKey = KEYS.find((key) => isPlanChat(`${key.plan.family}:saved`));
    if (planKey === undefined) throw new Error('no plan chat key spec');
    const kept = await readSettings(await viewOn({ front: `${planKey.plan.family}:kept-model` }));
    expect(kept.planChat).toBe(true);
    expect(settingsText(kept, { folder: d.cwd, mode: 'manual', theme: 'clay' })).toContain(`${PLAN_CHAT_NAME} on`);
    expect(await planChatSaid(plan, ['maybe'])).toEqual({ ok: false, error: 'usage: /settings plan-chat on|off' });
    expect(await planChatSaid(plan, ['on', 'extra'])).toEqual({ ok: false, error: 'usage: /settings plan-chat on|off' });
    expect((await readSettings(d)).planChat).toBe(false);
    expect(await planChatSaid({ enabled: () => false, save: () => Promise.reject(new Error('disk full')) }, ['on'])).toEqual({ ok: false, error: `${PLAN_CHAT_NAME} not kept — disk full` });
  });

  it('is one line a group, in the dialog\'s own words, and names the way to the dialog', async () => {
    const said = settingsText(await readSettings(await viewOn({})), { folder: '/work/shop', mode: 'auto-edits', theme: 'clay' });
    const lines = said.split('\n');
    expect(lines[0]).toBe('settings for shop');
    expect(lines[1]).toBe('work · mode auto-edits · effort low · review finished work off · next-line guess on · review PRs here off · fast mode ask');
    // A row of the Work tab, so it stands with work; it names what it does not cover, which takes a line of its own.
    expect(lines[2]).toBe(`your own work · ${ownWorkSaid(null)}`);
    // Your rules that set how Briefy works (task row 93), with none of them kept: what each is by default.
    expect(lines[3]).toBe('rules · new memory stays in its project · co-author line off · merge into your checkout’s branch · work lands squashed, planned work by merge commit');
    expect(lines[4]).toBe(`models · ${PLAN_CHAT_NAME} off · /settings plan-chat on|off`);
    expect(lines[5]).toBe(`limits · $${String(DEFAULT_LIMITS.goalUsd)} per planned work · $${String(DEFAULT_LIMITS.dayUsd)} a day · ${String(DEFAULT_LIMITS.workers)} tasks at once · context size CLI’s own`);
    // A folder git has never seen has no project to keep a rule in (task row 97): it says where they really go.
    const bare = await readSettings({ ...(await viewOn({})), repo: '' });
    expect(bare.rules).toEqual({ fresh: 'here', held: [], here: false });
    expect(settingsText(bare, { folder: '/work/notes', mode: 'auto-edits', theme: 'clay' }).split('\n')[3]).toMatch(/^rules · new memory holds everywhere · /u);
    expect(said).toContain('look · theme clay · marks dots');
    expect(said).toContain('site logins: https://shop.example · ChatGPT plan: not connected · API keys: none · agent keys in use: 0');
    expect(lines.at(-1)).toContain('^A s');
  });

  it('says the keep-or-move answer again: the card\'s two words, kept by its own setter, and what it is now', async () => {
    let answer = '';
    const chat = { answer: () => answer, save: (word: 'keep' | 'move') => { answer = word; return Promise.resolve(); } };
    const on = { keeps: () => ({ model: 'model-k', quota: 'api' as const }) };
    const now = async (): Promise<string> => { const said = await chatSaid(chat, [], on); return said.ok ? said.value : said.error; };
    expect(await now()).toBe('chat as each project chose · /settings chat keep|move');
    // `keep` names the model and who is billed before anything moves: the word is typed, not a card for a chat that exists.
    expect(await chatSaid(chat, ['keep'], on)).toEqual(ok('chat goes to model-k, billed to your API key, from your next line · /settings chat move goes to an installed CLI'));
    expect([answer, await now()]).toEqual(['keep', 'chat kept on your API or ChatGPT model · /settings chat keep|move']);
    expect([(await chatSaid(chat, ['move'], on)).ok, answer, await now()]).toEqual([true, 'move', 'chat on an installed CLI · /settings chat keep|move']);
    // A word that is neither keeps nothing.
    for (const rest of [['maybe'], ['keep', 'extra']]) expect(await chatSaid(chat, rest, on)).toEqual({ ok: false, error: 'usage: /settings chat keep|move' });
    expect(answer).toBe('move');
    expect(await chatSaid({ answer: () => '', save: () => Promise.reject(new Error('disk full')) }, ['keep'], on)).toEqual({ ok: false, error: 'chat choice not kept — disk full' });
    expect(await chatSaid(undefined, ['keep'], on)).toEqual({ ok: false, error: 'the chat choice is unavailable here' });
  });

  it.each([
    { quota: 'plan' as const, billed: 'on your plan' },
    { quota: 'local' as const, billed: 'on this machine, billed to nobody' },
  ])('says who a kept chat bills: $quota', async ({ quota, billed }) => {
    const said = await chatSaid({ answer: () => '', save: () => Promise.resolve() }, ['keep'], { keeps: () => ({ model: 'model-k', quota }) });
    expect(said).toEqual(ok(`chat goes to model-k, ${billed}, from your next line · /settings chat move goes to an installed CLI`));
  });

  it('keeps nothing where there is no chat to keep: the typed word moves nobody onto a model they never chose', async () => {
    let saves = 0;
    const save = (): Promise<void> => { saves += 1; return Promise.resolve(); };
    expect(await chatSaid({ answer: () => '', save }, ['keep'], { keeps: () => null })).toEqual({ ok: false, error: 'nothing to keep: no API key or ChatGPT plan model is signed in here · /key adds a key' });
    expect(saves).toBe(0);
  });

  it.each(['', 'models', 'look', 'unknown'])('answers /settings %s on the offline front, and says nothing a model would', async (tab) => {
    const b = await offlineFront();
    try {
      const said = turnText(await b.front.run(`/settings ${tab}`));
      expect(said).toMatch(/^settings for /u);
      expect(said).toContain('work · mode full-auto · effort own');
      expect(said).toContain('work lands squashed, planned work by merge commit');
      expect(said).not.toMatch(/\bgoal\b/u);
      expect(said).toContain(`models · ${PLAN_CHAT_NAME} off · /settings plan-chat on|off`);
      expect(turnText(await b.front.run('/settings plan-chat maybe'))).toBe('usage: /settings plan-chat on|off');
    } finally { await b.stop(); }
  });

  // The features a person can turn off (`core/config.ts featureSaid`): said last, each on until its word is off.
  it('says each feature and its switch on the last line, and refuses a word a switch does not take', async () => {
    const b = await offlineFront();
    try {
      expect(turnText(await b.front.run('/settings')).split('\n').at(-1)).toBe('features · the phone link on · made files on · GitHub issue intake on · /settings phone|files|issues on|off');
      expect(turnText(await b.front.run('/settings files maybe'))).toBe('usage: /settings phone|files|issues on|off');
    } finally { await b.stop(); }
  });
});

describe('/marks — the one setting the client held alone, kept in the config now', () => {
  it('says the current one, keeps a new one, and refuses a word it does not know', async () => {
    const { config } = await viewOn({});
    expect(await marksSaid([], config)).toEqual({ ok: true, value: 'marks dots · dots · symbols' });
    expect(await marksSaid(['Symbols'], config)).toEqual({ ok: true, value: 'marks symbols' });
    expect((await readConfig(config)).marks).toBe('symbols');
    expect(await marksSaid(['sparkles'], config)).toEqual({ ok: false, error: 'no such marks: sparkles · dots · symbols' });
    expect(JSON.parse(await readFile(config, 'utf8'))).toMatchObject({ marks: 'symbols' });
  });
});

describe('fast mode, changed after its card', () => {
  it('keeps yes and no as they are, and puts ask back as never answered', async () => {
    const saved: Partial<Config>[] = [];
    const set = fastSetter({ save: (patch) => Promise.resolve(void saved.push(patch)) });
    expect(await set('yes')).toContain('on at low');
    expect(await set('no')).toBe('fast mode off');
    expect(await set('ask')).toContain('asked again');
    expect(saved).toEqual([{ fastMode: 'yes' }, { fastMode: 'no' }, { fastMode: '' }]);
    expect([fastWordOf(''), fastWordOf('yes'), fastWordOf('maybe')]).toEqual(['ask', 'yes', 'ask']);
  });

  it('is `/effort fast`, and a word it does not take is refused with the three it does', async () => {
    const b = await offlineFront();
    expect(turnText(await b.front.run('/effort fast no'))).toBe('fast mode off');
    // Typed, a word it does not take makes the line a sentence; the settings door runs the line as it is and hears the refusal.
    const refused = await b.front.settings.line('/effort fast maybe');
    expect(refused.ok ? refused.value : refused.error).toMatch(/^usage: \/effort fast ask\|yes\|no — fast mode is ask now$/u);
  });

  it('says each effort in the words the dialog reads, and `/effort` still says every word', () => {
    expect(effortLine('medium')).toBe(`effort medium · low = ${EFFORT_SAID.low} · medium = ${EFFORT_SAID.medium} · high = ${EFFORT_SAID.high} · xhigh = ${EFFORT_SAID.xhigh} · max = ${EFFORT_SAID.max}`);
  });
});

/** The dialog's two calls on an offline front, as the client reaches them. */
type Answer = ReturnType<typeof settingsHandlers>[number][1];
const dialogDoor = async (): Promise<{ readonly table: Map<string, Answer>; readonly set: Answer | undefined }> => {
  const table = new Map(settingsHandlers(await offlineFront()));
  return { table, set: table.get('settings.set') };
};

describe('the dialog\'s door — the command table, no turn, and the event every client reads again on', () => {
  /** Every event the attachment's bus says from here on. */
  const heard = (b: Awaited<ReturnType<typeof offlineFront>>): readonly Stamped[] => {
    const said: Stamped[] = [];
    b.bus.subscribe((e) => {
      said.push(e);
    });
    return said;
  };

  it('answers a settings line with no turn on the bus, and says settings.changed', async () => {
    const b = await offlineFront();
    const seen = heard(b);
    expect(await b.front.settings.line('/effort high')).toEqual({ ok: true, value: effortLine('high') });
    expect(seen.map((e) => e.type)).toEqual(['settings.changed']);
    expect(seen[0]).toMatchObject({ what: '/effort' });
  });

  it('says settings.changed after a typed move too, and never after a bare read or a refusal', async () => {
    const b = await offlineFront();
    const seen = heard(b);
    await b.front.run('/effort');
    await b.front.settings.line('/effort fast maybe');
    expect(seen.filter((e) => e.type === 'settings.changed')).toEqual([]);
    // Not `low`: its first move asks the fast-mode card, and nobody here answers it.
    await b.front.run('/effort high');
    expect(seen.filter((e) => e.type === 'settings.changed')).toHaveLength(1);
  });

  it('takes only the dialog\'s own choices: a line that opens a card or reads a list is typed, not run quietly', async () => {
    const { table, set } = await dialogDoor();
    expect(await set?.({ line: '/linear connect' })).toEqual({ ok: false, error: '/linear is not a choice the settings dialog makes — type it in the composer' });
    expect(await set?.({ line: '/effort high' })).toEqual({ ok: true, value: effortLine('high') });
    expect(await set?.({})).toEqual({ ok: false, error: 'settings.set needs {line} or {setting}' });
    const got = await table.get('settings.get')?.(undefined);
    expect(settingsView.parse(got?.ok === true ? got.value : null)).toMatchObject({ effort: 'high', marks: 'dots' });
  });

  it('answers the dialog\'s own change through settings.set from memory', async () => {
    const { table, set } = await dialogDoor();
    const marks = async (): Promise<string> => {
      const got = await table.get('settings.get')?.(undefined);
      return settingsView.parse(got?.ok === true ? got.value : null).marks;
    };
    const was = await marks();
    const other = was === 'dots' ? 'symbols' : 'dots';
    expect(await set?.({ line: `/marks ${other}` })).toEqual({ ok: true, value: `marks ${other}` });
    expect(await marks()).toBe(other);
    expect(await set?.({ line: `/marks ${was}` })).toEqual({ ok: true, value: `marks ${was}` });
    expect(await marks()).toBe(was);
  });

  // Task row 97 (the owner, 2026-10-08: "when i click on \"this project\" it takes me in chat"): the rules tab's choices
  // and a ceiling are kept by the same door, no turn — and a choice taken back is the one in force.
  const rulesOn = async (): Promise<{
    readonly set: Awaited<ReturnType<typeof dialogDoor>>['set'];
    readonly view: () => Promise<ReturnType<typeof settingsView.parse>>;
    readonly rules: () => Promise<ReturnType<typeof settingsView.parse>['rules']>;
  }> => {
    const { table, set } = await dialogDoor();
    const view = async (): Promise<ReturnType<typeof settingsView.parse>> => {
      const got = await table.get('settings.get')?.(undefined);
      return settingsView.parse(got?.ok === true ? got.value : null);
    };
    const rules = async (): Promise<ReturnType<typeof settingsView.parse>['rules']> => (await view()).rules;
    return { set, view, rules };
  };
  it('keeps the settings the dialog makes, quietly, and takes a choice back to the default', async () => {
    const { set, rules } = await rulesOn();
    expect(await rules()).toMatchObject({ fresh: 'here', held: [] });
    expect((await set?.({ setting: { fresh: 'everywhere' } }))?.ok).toBe(true);
    expect(await rules()).toMatchObject({ fresh: 'everywhere', held: [{ kind: 'fresh', value: 'everywhere', where: 'everywhere' }] });
    expect((await set?.({ setting: { fresh: null } }))?.ok).toBe(true);
    expect(await rules()).toMatchObject({ fresh: 'here', held: [] });
  });

  it.each(['squash', 'merge', 'rebase'] as const)('keeps the %s way as a setting, takes it back, and refuses any rule-shaped line', async (word) => {
    const { set, view, rules } = await rulesOn();
    expect((await set?.({ setting: { way: word } }))?.ok).toBe(true);
    expect((await rules()).held.find((h) => h.kind === 'way')).toMatchObject({ value: word, where: 'everywhere' });
    expect(settingsText(await view(), { folder: '/work/shop', mode: 'auto-edits', theme: 'clay' })).toContain(`work lands ${word}\n`);
    expect((await set?.({ setting: { way: null } }))?.ok).toBe(true);
    expect((await rules()).held).toEqual([]);
    expect(await set?.({ line: '# never push to main' })).toEqual({ ok: false, error: '# is not a choice the settings dialog makes — type it in the composer' });
    expect((await set?.({ setting: { way: 'sideways' } }))?.ok).toBe(false);
  });
});

// The dialog's ceilings and counts are settings, read as keys by the fleet and the floors (`core/setting.ts`) — no
// sentence is kept for them, and none is read.
describe('a ceiling moved from the dialog is a setting, and the reading moves with it', () => {
  it('keeps the goal and day ceilings for every project and the count for this one, and keeps no rule', async () => {
    const b = await bootScripted(quietWorker(), await tempRepo());
    const set = new Map(settingsHandlers(b)).get('settings.set');
    for (const keep of [{ setting: { goalUsd: 8, dayUsd: 30 } }, { setting: { here: 3 }, here: true }]) expect((await set?.(keep))?.ok).toBe(true);
    // Nothing named the daemon's count, so it is what this machine holds.
    const { holds } = b.front.settings.fleet().view;
    expect(b.front.settings.fleet().view.limits).toMatchObject({ goalUsd: 8, dayUsd: 30, here: 3, workers: holds });
    expect(turnText(await b.front.run('/settings'))).toContain(`limits · $8 per planned work · $30 a day · ${String(holds)} tasks at once`);
    const rules = b.store.byKind('rule');
    expect(rules.ok ? rules.value : null).toEqual([]);
    expect((await set?.({ setting: { goalUsd: null, dayUsd: null } }))?.ok).toBe(true);
    expect(b.front.settings.fleet().view.limits).toMatchObject({ goalUsd: DEFAULT_LIMITS.goalUsd, dayUsd: DEFAULT_LIMITS.dayUsd });
    await b.stop();
  });
});

describe('every row that keeps a value says so, and reads it back', () => {
  /** Rows whose change needs a login or a network, which no test has. */
  const LEFT_OUT: Readonly<Record<string, string>> = {
    endpoints: 'asks the server for its models',
    'native-codex': 'needs the sign-in command of an installed CLI',
  };
  /** What a typed row is given: the first of these it takes that it does not hold already. */
  const TYPED = ['1', '2'];

  /** How many times `bus` has said that a setting moved. */
  const movesOn = (bus: Pick<Booted['bus'], 'subscribe'>): (() => number) => {
    let moves = 0;
    bus.subscribe((e) => { if (e.type === 'settings.changed') moves += 1; });
    return () => moves;
  };

  /** A daemon that keeps its settings in the run's own config file, with the doors `daemon.ts` opens on them. */
  const daemon = async (): Promise<{ readonly table: Map<string, Answer>; readonly heard: () => number; readonly read: () => Promise<SettingsInput> }> => {
    const was = await readConfig(paths.config), offline = (): Promise<ReturnType<typeof err<string>>> => Promise.resolve(err('offline'));
    const o: BootOptions = { cwd: await tempRepo(), db: join(await tempDir(), 'briefy.sqlite'), auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], machine: { totalBytes: 2 ** 34, cores: 8 }, doors: NO_DOORS, sweeper: SCRIPTED_MACHINE, gh: offline };
    const shared = await bootShared(o);
    if (!shared.ok) throw new Error(shared.error);
    const { config, save, close } = shared.value, attached = await attachRepo(shared.value, o);
    if (!attached.ok) throw new Error(attached.error);
    const b = attached.value;
    onTestFinished(async () => { await b.stop(); await close(); await writeConfig(paths.config, was); holdSettings(was.prefer); });
    startBackends({ config, save, extension: () => null, own: null, door: null });
    startUpdatePill({ config, save, version: () => null, how: () => '', emit: () => undefined, check: () => Promise.resolve('') });
    const heard = movesOn(b.bus);
    const table = new Map(settingsHandlers(b));
    const read = async (): Promise<SettingsInput> => {
      const got = await table.get('settings.get')?.({}, undefined, () => Promise.resolve('here'));
      const view = settingsView.parse(got?.ok === true ? got.value : null);
      return { ...SETTINGS_DEMO, view, theme: asTheme(config().theme) ?? DEFAULT_THEME, ui: { ...SETTINGS_DEMO.ui, marks: marksOf(view.marks) } };
    };
    return { table, heard, read };
  };

  /** A change of the row to a value it does not hold: what the dialog sends for it. */
  const changeOf = (row: SettingRow, s: SettingsInput): readonly Command[] => {
    if (row.kind === 'fact') return [];
    if (row.kind === 'go') return row.go(s);
    if (row.kind === 'choice') return row.choose(row.choices.findLast((x) => x.word !== row.current(s))?.word ?? '', s);
    const keep = TYPED.filter((t) => t !== row.shown(s).text).map((t) => row.rule(t, s)).find((k) => k !== null);
    if (keep === undefined) throw new Error(`${row.id} takes none of ${TYPED.join(', ')}: give it one it takes`);
    return kept(keep);
  };

  it('on every tab, through the dialog’s own calls', async () => {
    const d = await daemon(), walked: string[] = [];
    const rows = TABS.flatMap(rowsOf);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(Object.keys(LEFT_OUT)));
    for (const row of rows.filter((r) => LEFT_OUT[r.id] === undefined)) {
      const before = await d.read();
      // A row that opens a list, runs a line in the chat or holds for this window alone calls none of these.
      for (const c of changeOf(row, before)) {
        const door = c.type === 'call' ? d.table.get(c.method) : undefined;
        if (c.type !== 'call' || door === undefined) continue;
        const heard = d.heard();
        expect(await door(c.params, undefined, () => Promise.resolve('here')), row.id).toMatchObject({ ok: true });
        expect(d.heard(), row.id).toBeGreaterThan(heard);
        expect(valueSaid(row, await d.read()), row.id).not.toBe(valueSaid(row, before));
        walked.push(row.id);
      }
    }
    expect(walked).toEqual(expect.arrayContaining(['own-work', 'context-size', 'rules-coauthor', 'rules-into', 'goal', 'day', 'updates', 'native-codex-stop']));
  });

  it('is said once when a ChatGPT sign-in is kept and once when it is signed out, naming no account', async () => {
    const b = await offlineFront(), said: Stamped[] = [];
    b.bus.subscribe((e) => said.push(e));
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 200 })));
    onTestFinished(async () => { vi.unstubAllGlobals(); await b.stop(); });
    const table = new Map(settingsHandlers(b)), moves = (): readonly unknown[] => said.flatMap((e) => (e.type === 'settings.changed' ? [e.what] : []));
    expect((await table.get('chatgpt.signOut')?.({}))?.ok).toBe(true);
    expect(moves()).toEqual([]);
    expect((await table.get('chatgpt.keep')?.({ record: planRecord() }))?.ok).toBe(true);
    expect(moves()).toEqual(['/chatgpt']);
    expect((await table.get('chatgpt.signOut')?.({}))?.ok).toBe(true);
    expect(moves()).toEqual(['/chatgpt', '/chatgpt']);
    expect(JSON.stringify(said)).not.toContain(planRecord().email);
  });

  it('is said once when a ChatGPT sign-in is kept and once when it is signed out, naming no account', async () => {
    const b = await offlineFront(), said: Stamped[] = [];
    b.bus.subscribe((e) => said.push(e));
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 200 })));
    onTestFinished(async () => { vi.unstubAllGlobals(); await b.stop(); });
    const table = new Map(settingsHandlers(b)), moves = (): readonly unknown[] => said.flatMap((e) => (e.type === 'settings.changed' ? [e.what] : []));
    expect((await table.get('chatgpt.signOut')?.({}))?.ok).toBe(true);
    expect(moves()).toEqual([]);
    expect((await table.get('chatgpt.keep')?.({ record: planRecord() }))?.ok).toBe(true);
    expect(moves()).toEqual(['/chatgpt']);
    expect((await table.get('chatgpt.signOut')?.({}))?.ok).toBe(true);
    expect(moves()).toEqual(['/chatgpt', '/chatgpt']);
    expect(JSON.stringify(said)).not.toContain(planRecord().email);
  });

  it('is said after a typed /budget too, and not after one it refuses', async () => {
    const b = await offlineFront();
    const heard = movesOn(b.bus);
    onTestFinished(async () => { await b.stop(); await writeConfig(paths.config, { prefer: {} }); holdSettings({}); });
    await b.front.run('/budget day none');
    expect(heard()).toBe(0);
    await b.front.run('/budget day 30');
    expect(heard()).toBe(1);
  });
});
