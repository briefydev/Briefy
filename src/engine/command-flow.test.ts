import { leftPlace, placeUi } from './attach.js';
import { scrolledIn } from '../ui/cockpit-tree.js';
import { SETTINGS_DEMO, settingsIn } from '../ui/screens/settings-dialog.js';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient, frontList } from '../evals/frame-fixture.js';
import { sessionOn } from './loop-fixture.js';
import { openCommandFlow, commandAction } from './command-flow.js';
import { choicesForField } from './command-choices.js';
import { noneOffered } from '../core/task-takes.js';
import { settingsTarget } from '../ui/command-spec.js';
import { TABS } from '../ui/settings-rows.js';
import { barRow } from '../ui/settings-model.js';
import { readCommand, readText } from './command-read.js';
import { lineOf } from '../ui/command-form.js';
import { tabOf, dropTab, newTab, selectedIn } from '../ui/cockpit-tree.js';
import { routeKey, NO_KEYS } from '../ui/keymap.js';
import { DOCK_DEFAULT } from '../ui/screens/cockpit-dock.js';
import { lineFromBox } from './line-box.js';

const deps = { changed: () => undefined, runLine: () => undefined };
const SIZES = [{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }];
const pending = () => {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise<unknown>((done) => { resolve = done; });
  return { promise, resolve: (value: unknown) => { resolve(value); } };
};

describe('command flow actions and navigation', () => {
  // 2026-12-12: a bare `/own-calls` still pointed at the row taken out on 2026-11-26 and opened settings on its first row.
  // The command itself is gone (wave 7): the word opens nothing.
  it('opens settings on the row each bare setting command names, and nothing for the retired `/own-calls`', () => {
    for (const [command, id] of Object.entries(settingsTarget)) {
      const s = sessionOn(fakeClient(() => '').client);
      expect(openCommandFlow(s, command)).toBe(true);
      const at = s.state().ui.settings;
      // The row the bar is on, among the rows on screen: a row shown only where it can act is not counted.
      expect([command, at === null ? '' : barRow(TABS, at, settingsIn(s.frame()))?.id]).toEqual([command, id]);
    }
    expect(openCommandFlow(sessionOn(fakeClient(() => '').client), '/own-calls')).toBe(false);
  });
  // A sentence that starts with a reading command's name was read into a tab as that command.
  it('reads a command’s own line into a tab, and leaves a sentence that starts with its name to the chat', () => {
    const s = sessionOn(fakeClient(() => ({ text: 'read' })).client);
    for (const line of ['/trace shows nothing', '/failures in CI today', '/help me fix the login page', '/review the PR for auth', '/audit log is empty', '/drive keys are missing']) {
      expect([line, openCommandFlow(s, line)]).toEqual([line, false]);
    }
    expect(s.state().ui.commandReads ?? {}).toEqual({});
    expect(['/failures days', '/help merge', '/review 7'].map((line) => openCommandFlow(s, line))).toEqual([true, true, true]);
  });
  it.each(['rename', 'tell', 'into'] as const)('shows a completed %s action on its visible parent form and cannot send it twice', async (kind) => {
    const fake = fakeClient(() => `Completed ${kind} for #7`);
    const s = sessionOn(fake.client);
    openCommandFlow(s, `/${kind}`);
    const form = s.state().ui.commandForm;
    if (form === undefined || form === null) throw new Error('No task command form');
    s.patch({ commandForm: { ...form, values: { task: '7' }, known: { task: [{ value: '7', label: 'Task #7' }] } } });
    commandAction(s, deps, { kind: 'submit' });
    expect(s.state().ui.newPick?.line).toEqual({ kind, taskId: '7' });
    lineFromBox(s, { say: () => undefined, runLine: deps.runLine }, { kind, taskId: '7' }, 'new-value');
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.completed).toBe(true); });
    expect(s.state().ui.newTask).toBeNull();
    expect(s.plan().map((row) => row.line.map((span) => span.text).join('')).join('\n')).toContain(`Completed ${kind} for #7`);
    commandAction(s, deps, { kind: 'submit' });
    expect(s.state().ui.newTask).toBeNull();
    expect(fake.calls.filter((method) => method === `task.${kind}`)).toHaveLength(1);
  });

  it('loads available choices, keeps errors beside the form, and submits only once', async () => {
    const wait = pending();
    const fake = fakeClient((method) => method === 'turn.run' ? wait.promise : [{ value: '7', label: 'Keep the footer visible', description: 'rule · owner · this repo' }]);
    const s = sessionOn(fake.client);
    const checkRepeat = (): void => {
      commandAction(s, deps, { kind: 'submit' });
      expect(fake.calls.filter((m) => m === 'turn.run')).toHaveLength(1);
    };
    expect(openCommandFlow(s, '/forget')).toBe(true);
    expect(fake.calls).toEqual([]);
    commandAction(s, deps, { kind: 'edit', index: 0 });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.busy).toBe(false); });
    for (const c of routeKey(s.keyContext('', { ...NO_KEYS, return: true }))) if (c.type === 'patch') s.patch(c.patch);
    commandAction(s, deps, { kind: 'submit' });
    checkRepeat();
    expect(fake.asked.at(-1)?.params).toEqual({ input: '/forget 7' });
    wait.resolve({ text: 'Forgot that fact.' });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.completed).toBe(true); });
    checkRepeat();
  });
  it('cannot run a previewed write when its preview is invalid, and retains the full refusal', async () => {
    const fake = fakeClient(() => ({ valid: false, text: 'GitHub authentication failed\nUse the existing sign-in and try again.' }));
    const s = sessionOn(fake.client);
    openCommandFlow(s, '/publish');
    const f = s.state().ui.commandForm;
    if (f === undefined || f === null) throw new Error('No publish form');
    s.patch({ commandForm: { ...f, values: { name: 'demo', visibility: '' } } });
    commandAction(s, deps, { kind: 'submit' });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.preview?.line).toBe('/publish demo'); });
    expect(s.state().ui.commandForm?.preview?.text).toContain('Use the existing sign-in');
    expect(fake.calls.every((m) => m === 'command.preview')).toBe(true);
  });
  it('a late choice response cannot reopen a dismissed form', async () => {
    const wait = pending();
    const fake = fakeClient(() => wait.promise);
    const s = sessionOn(fake.client);
    openCommandFlow(s, '/forget');
    commandAction(s, deps, { kind: 'edit', index: 0 });
    s.patch({ commandForm: null });
    wait.resolve([{ value: '1', label: 'Old result' }]);
    await wait.promise;
    await Promise.resolve();
    expect(s.state().ui.commandForm).toBeNull();
  });
  it('long results arrive with motion off and Escape returns to the source form', async () => {
    const fake = fakeClient(() => ({ text: 'First event\nLast event' }));
    const s = sessionOn(fake.client);
    const changed = vi.fn();
    s.patch({ motion: false });
    openCommandFlow(s, '/trace');
    const f = s.state().ui.commandForm;
    if (f === undefined || f === null) throw new Error('No trace form');
    s.patch({ commandForm: { ...f, values: { task: '7' }, known: { task: [{ value: '7', label: 'A task' }] } } });
    commandAction(s, { ...deps, changed }, { kind: 'submit' });
    const pane = tabOf(s.state().ui.cockpit).focused;
    await vi.waitFor(() => { expect(s.state().ui.commandReads?.[pane]?.text).toBe('First event\nLast event'); });
    expect(changed).toHaveBeenCalled();
    expect(tabOf(s.state().ui.cockpit).panes[pane]?.reading).toBe(true);
    for (const c of routeKey(s.keyContext('', { ...NO_KEYS, escape: true }))) if (c.type === 'patch') s.patch(c.patch);
    expect(s.state().ui.commandForm?.values['task']).toBe('7');
  });
  it('a stale read does not overwrite a new tab that reuses the closed tab ID', async () => {
    const wait = pending();
    let calls = 0;
    const fake = fakeClient(() => ++calls === 1 ? wait.promise : { text: 'Current result' });
    const s = sessionOn(fake.client);
    readCommand(s, '/study');
    s.patch({ cockpit: dropTab(s.state().ui.cockpit, s.state().ui.cockpit.at) });
    readCommand(s, '/audit');
    const pane = tabOf(s.state().ui.cockpit).focused;
    await vi.waitFor(() => { expect(s.state().ui.commandReads?.[pane]?.text).toBe('Current result'); });
    wait.resolve({ text: 'Stale result' });
    await wait.promise;
    await Promise.resolve();
    expect(s.state().ui.commandReads?.[pane]?.text).toBe('Current result');
  });
  /** A session whose settings are the demo's with `patch` over them, as `settings.get` would have answered. */
  const settled = (patch: Partial<NonNullable<typeof SETTINGS_DEMO.view>>): ReturnType<typeof sessionOn> => {
    const s = sessionOn(fakeClient(() => null).client);
    const settings = SETTINGS_DEMO.view;
    if (settings === null) throw new Error('Missing settings fixture');
    s.setExtra((extra) => ({ ...extra, settings: { ...settings, ...patch } }));
    return s;
  };
  it('answers /role supervisor: there is none here', () => {
    const s = settled({});
    openCommandFlow(s, '/role supervisor');
    const text = s.state().ui.commandReads?.[tabOf(s.state().ui.cockpit).focused]?.text ?? '';
    expect([s.state().ui.picking, text.includes('There is no supervisor here'), text.includes('/role supervisor <model>')]).toEqual([false, true, false]);
  });
  // An empty picker is drawn nowhere and still holds Esc: with no model listed the line goes on as typed (steer.test.ts).
  it('opens the model picker only with a model to pick, and otherwise lets the line go on', () => {
    const s = sessionOn(fakeClient(() => null).client);
    for (const line of ['/models', '/use', '/role worker']) expect(openCommandFlow(s, line)).toBe(false);
    expect(s.state().ui.picking).toBe(false);
    s.setExtra((extra) => ({ ...extra, fronts: frontList() }));
    expect(openCommandFlow(s, '/models')).toBe(true);
    expect(s.state().ui).toMatchObject({ picking: true, pickFor: 0 });
  });
  it('keeps typed complete arguments as shortcuts while bare commands open their forms', () => {
    const s = sessionOn(fakeClient(() => null).client);
    expect(openCommandFlow(s, '/resume 7 continue')).toBe(false);
    expect(openCommandFlow(s, '/resume')).toBe(true);
    const f = s.state().ui.commandForm;
    expect(f === undefined || f === null ? null : lineOf(f)).toBe('/resume');
  });
  // Walk 7: a bare `/merge` opened a list of every task, and the next chat lines went into its search.
  it('a bare /merge lists finished work alone: none lets the line go on, one goes to its merge card', () => {
    const s = sessionOn(fakeClient(() => null).client, { repo: '/demo' });
    const made = (id: string, seq: number): void => { s.event({ type: 'task.created', taskId: id, brief: `task ${id}`, compiled: null, seq, at: seq, repo: '/demo' }); };
    made('6', 1);
    made('7', 2);
    const run = { changed: () => undefined, runLine: () => undefined };
    expect(openCommandFlow(s, '/merge', () => undefined, run)).toBe(false);
    expect(s.state().ui.commandForm ?? null).toBeNull();
    s.event({ type: 'task.done', taskId: '7', workerId: 'w7', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: 'b7', firstDone: true, reviewOf: null, seq: 3, at: 3, repo: '/demo' });
    expect(openCommandFlow(s, '/merge', () => undefined, run)).toBe(true);
    expect(s.state().ui.confirm).toMatchObject({ act: { text: '/merge 7' } });
  });
  // A picker offers what its command can act on, and says why when that is nothing.
  it('offers /kill only what is still going, and says so when nothing is', async () => {
    const s = sessionOn(fakeClient(() => null).client, { repo: '/demo' });
    s.event({ type: 'task.created', taskId: '8', brief: 'task 8', compiled: null, seq: 1, at: 1, repo: '/demo' });
    s.event({ type: 'task.created', taskId: '9', brief: 'task 9', compiled: null, seq: 2, at: 2, repo: '/demo' });
    s.event({ type: 'task.failed', taskId: '9', message: 'it failed', seq: 3, at: 3, repo: '/demo' });
    openCommandFlow(s, '/kill');
    const form = s.state().ui.commandForm, field = form?.spec.operations[0]?.fields[0];
    if (form === undefined || form === null || field === undefined) throw new Error('No /kill form');
    expect(await choicesForField(s, field, form)).toMatchObject({ ok: true, value: [{ value: '8' }] });
    s.event({ type: 'task.failed', taskId: '8', message: 'it failed', seq: 4, at: 4, repo: '/demo' });
    expect(await choicesForField(s, field, form)).toEqual({ ok: false, error: noneOffered('/kill') });
  });
  // `/recheck` runs failed planned work again: its picker lists the goals the daemon checks again, and says when none is.
  it('offers /recheck the planned work that failed, and says so when none did', async () => {
    let goals = [{ id: 'g1', line: 'add the export', state: 'failed', summary: '' }, { id: 'g2', line: 'add the import', state: 'running', summary: '' }];
    const s = sessionOn(fakeClient((method) => (method === 'goals.list' ? goals : null)).client, { repo: '/demo' });
    openCommandFlow(s, '/recheck');
    const form = s.state().ui.commandForm, field = form?.spec.operations[0]?.fields[0];
    if (form === undefined || form === null || field === undefined) throw new Error('No /recheck form');
    expect(await choicesForField(s, field, form)).toEqual({ ok: true, value: [{ value: 'g1', label: 'g1 · add the export', description: 'failed' }] });
    goals = [{ id: 'g2', line: 'add the import', state: 'running', summary: '' }];
    expect(await choicesForField(s, field, form)).toEqual({ ok: false, error: 'No planned work here failed, so there is nothing to check again.' });
  });
  it('offers actual worker IDs for pins and repaints when choices arrive', async () => {
    const s = sessionOn(fakeClient(() => ({ text: 'No pin' })).client, { adapters: ['worker-a', 'worker-b'] });
    const changed = vi.fn();
    openCommandFlow(s, '/pin');
    commandAction(s, deps, { kind: 'choose', index: 0 });
    commandAction(s, { ...deps, changed }, { kind: 'edit', index: 0 });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.busy).toBe(false); });
    expect(s.state().ui.commandForm?.choices.map((c) => c.value)).toEqual(['worker-a', 'worker-b']);
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it('offers connected teams after Linear sign-in completes', async () => {
    const fake = fakeClient((method, params) => method === 'command.options' ? [{ value: 'team-a', label: 'Product team' }] : { text: JSON.stringify(params).includes('/linear connect') ? 'linear: connected as owner' : 'linear: not connected' });
    const s = sessionOn(fake.client);
    openCommandFlow(s, '/linear');
    commandAction(s, deps, { kind: 'choose', index: 0 });
    commandAction(s, deps, { kind: 'submit' });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.editing).toBe('team'); });
    expect(s.state().ui.commandForm?.choices).toEqual([{ value: 'team-a', label: 'Product team' }]);
  });
});

it.each(SIZES)('renders and pages reading output at $cols columns, then returns to its source tab', (size) => {
  const s = sessionOn(fakeClient(() => null).client);
  s.set({ size });
  s.patch({ cockpitAt: { ...s.state().ui.cockpitAt, dock: DOCK_DEFAULT }, cockpit: { ...s.state().ui.cockpit, dockCollapsed: false } });
  const source = tabOf(s.state().ui.cockpit).id;
  readText(s, 'Saved output', Array.from({ length: 100 }, (_, i) => `entry-${String(i).padStart(3, '0')}`).join('\n'));
  const pane = tabOf(s.state().ui.cockpit).focused;
  const text = (): string => s.plan().map((row) => row.line.map((span) => span.text).join('')).join('\n');
  expect(text()).toContain('entry-000');
  expect(s.rooms()[pane]?.total).toBe(100);
  for (const c of routeKey(s.keyContext('', { ...NO_KEYS, pageDown: true }))) if (c.type === 'patch') s.patch(c.patch);
  expect(tabOf(s.state().ui.cockpit).panes[pane]?.back).toBeGreaterThan(0);
  expect(text()).not.toContain('entry-000');
  for (const c of routeKey(s.keyContext('', { ...NO_KEYS, escape: true }))) if (c.type === 'patch') s.patch(c.patch);
  expect(tabOf(s.state().ui.cockpit).id).toBe(source);
  expect(s.state().ui.commandReads?.[pane]?.text).toContain('entry-099');
});

it('keeps reading output and scroll state with its repository, and marks an interrupted read', () => {
  const s = sessionOn(fakeClient(() => new Promise(() => undefined)).client);
  const text = Array.from({ length: 100 }, (_, i) => `Line ${String(i)}`).join('\n');
  readText(s, 'Saved output', text);
  const pane = tabOf(s.state().ui.cockpit).focused;
  const cockpit = scrolledIn(s.state().ui.cockpit, pane, -8, { total: 100, shown: 12 });
  s.patch({ cockpit });
  expect(tabOf(cockpit).panes[pane]?.back).toBe(8);
  const saved = leftPlace(s.state(), s.frame());
  const restored = placeUi(s.state().ui.cockpit, saved, undefined, s.state().tree);
  expect(restored.commandReads?.[pane]?.text).toBe(text);
  expect(tabOf(restored.cockpit).panes[pane]?.back).toBe(8);
  readCommand(s, '/audit');
  const pendingPane = tabOf(s.state().ui.cockpit).focused;
  const left = leftPlace(s.state(), s.frame());
  expect(left.commandReads?.[pendingPane]?.text).toContain('before this result arrived');
});

// The first-time walk (2026-11-28): `/done` typed on the agent's own tab still opened a form asking which task.
describe('a command typed bare on a task’s own tab', () => {
  const standing = (o: { readonly onTab: boolean }) => {
    const ran: string[] = [];
    const s = sessionOn(fakeClient(() => null).client, { repo: '/demo' });
    s.event({ type: 'task.created', taskId: '18', brief: 'Codex · yours to drive', compiled: null, seq: 1, at: 1, repo: '/demo' });
    s.event({ type: 'task.started', taskId: '18', workerId: 'room-18', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at: 2, repo: '/demo' });
    s.event({ type: 'task.created', taskId: '19', brief: 'a task of Briefy’s own', compiled: null, seq: 3, at: 3, repo: '/demo' });
    const tab = selectedIn(newTab(s.state().ui.cockpit, { label: '⬢ #18' }), '18');
    s.patch({ cockpit: o.onTab ? tab : { ...tab, front: true }, selected: '18' });
    const run = { changed: () => undefined, runLine: (line: string) => { ran.push(line); } };
    return { s, ran, run };
  };

  it('is about the task in front: /done runs on the agent, as `/done 18` typed, with no form asking which', () => {
    const { s, ran, run } = standing({ onTab: true });
    expect(openCommandFlow(s, '/done', () => undefined, run)).toBe(true);
    expect([ran, s.state().ui.commandForm]).toEqual([['/done 18'], null]);
  });

  it('opens the review of the task in front on a bare /review, never the setting, and asks which elsewhere', () => {
    const { s, ran, run } = standing({ onTab: true });
    openCommandFlow(s, '/review', () => undefined, run);
    expect([ran, s.state().ui.commandForm, s.state().ui.settings]).toEqual([['/review 18'], null, null]);
    const briefy = standing({ onTab: false });
    openCommandFlow(briefy.s, '/review', () => undefined, briefy.run);
    expect([briefy.ran, briefy.s.state().ui.settings]).toEqual([[], null]);
    expect(briefy.s.state().ui.commandForm?.spec.operations.map((o) => o.title)).toEqual(['Read saved review', 'Run fresh review', 'Review pull request', 'Setting: review finished tasks']);
  });

  it.each(SIZES)('answers a bare /why for the task in front, and draws both of its choices elsewhere, at $cols columns', (size) => {
    const { s, ran, run } = standing({ onTab: true });
    openCommandFlow(s, '/why', () => undefined, run);
    expect([ran, s.state().ui.commandForm]).toEqual([['/why 18'], null]);
    const briefy = standing({ onTab: false });
    briefy.s.set({ size });
    const text = (): string => briefy.s.plan().map((row) => row.line.map((span) => span.text).join('')).join('\n');
    openCommandFlow(briefy.s, '/why', () => undefined, briefy.run);
    expect(briefy.ran).toEqual([]);
    for (const title of ['Where a memory came from', 'Why a task is where it is']) expect(text()).toContain(title);
    commandAction(briefy.s, briefy.run, { kind: 'choose', index: 1 });
    expect(text()).toContain('Task:');
    const form = briefy.s.state().ui.commandForm;
    if (form === undefined || form === null) throw new Error('No form for the task');
    briefy.s.patch({ commandForm: { ...form, values: { task: '19' }, known: { task: [{ value: '19', label: 'Task #19' }] } } });
    commandAction(briefy.s, briefy.run, { kind: 'submit' });
    expect([briefy.ran, briefy.s.state().ui.commandForm]).toEqual([['/why 19'], null]);
  });

  it('chooses it for every command whose field lists it, and asks for what is still missing', () => {
    const { s, ran, run } = standing({ onTab: true });
    openCommandFlow(s, '/undo', () => undefined, run);
    expect([ran, s.state().ui.commandForm?.values['task'], s.state().ui.commandForm?.at]).toEqual([[], '18', 1]);
    // One with operations to choose from takes it once you choose; a stop still asks before it acts.
    openCommandFlow(s, '/kill', () => undefined, run);
    commandAction(s, deps, { kind: 'choose', index: 0 });
    expect(s.state().ui.commandForm?.values['task']).toBe('18');
  });

  it('chooses nothing for a field that does not list it, nor on the Briefy tab, where the selection is only viewing', () => {
    const queued = standing({ onTab: true });
    openCommandFlow(queued.s, '/first', () => undefined, queued.run);
    expect([queued.ran, queued.s.state().ui.commandForm?.values['task'] ?? '']).toEqual([[], '']);
    const briefy = standing({ onTab: false });
    openCommandFlow(briefy.s, '/done', () => undefined, briefy.run);
    expect([briefy.ran, briefy.s.state().ui.commandForm?.values['task'] ?? '']).toEqual([[], '']);
  });

  // Walk 8, item 24: `/undo` on a merged agent's tab chose it, and the daemon answered `#17 is not an agent here`.
  it.each(['task.merged', 'task.failed'] as const)('neither chooses nor lists an agent open no longer (%s): the open ones alone are agents', async (type) => {
    const { s, ran, run } = standing({ onTab: true });
    s.event({ type: 'task.started', taskId: '19', workerId: 'room-19', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 4, at: 4, repo: '/demo' });
    s.event(type === 'task.merged' ? { type, taskId: '18', branch: 'b18', files: [], auto: false, seq: 5, at: 5, repo: '/demo' } : { type, taskId: '18', message: 'killed by you: finished with it', seq: 5, at: 5, repo: '/demo' });
    openCommandFlow(s, '/undo', () => undefined, run);
    expect([ran, s.state().ui.commandForm?.values['task'] ?? '']).toEqual([[], '']);
    commandAction(s, deps, { kind: 'edit', index: 0 });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.choices.map((c) => c.value)).toEqual(['19']); });
  });

  // A run's /undo after four landings showed an empty list and "No choices are available here yet".
  it('says what /undo covers, and what takes back the chat’s edits and a merge, where no agent turn is there to put back', async () => {
    const { s, run } = standing({ onTab: true });
    s.event({ type: 'task.merged', taskId: '18', branch: 'b18', files: [], auto: false, seq: 5, at: 5, repo: '/demo' });
    openCommandFlow(s, '/undo', () => undefined, run);
    commandAction(s, deps, { kind: 'edit', index: 0 });
    await vi.waitFor(() => { expect(s.state().ui.commandForm?.message).not.toBe(''); });
    expect([s.state().ui.commandForm?.choices, s.state().ui.commandForm?.message]).toEqual([[], '/undo puts back files an agent CLI changed in its own tab (/drive), and none has here yet. ^Z takes back the newest change instead: the chat’s own edits, or a merge, as a revert commit.']);
  });
});
