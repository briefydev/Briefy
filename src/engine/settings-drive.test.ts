// The settings dialog driven the way the owner drives it (2026-10-01): the real client loop on a terminal, real SGR
// reports, and the claim every pointer case here makes (M1) — **a click and the key do the same thing**, asserted as
// the same call reaching the daemon from two mounts, one driven each way.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { writeConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { holdSettings } from '../core/setting.js';
import { offlineFront } from '../harness/fixture.js';
import { settingsHandlers } from '../harness/settings-handlers.js';
import { agreed, askedFor, click, clickOn, emitted, findText, mount, settle, typeLine, type Mounted } from './drive-fixture.js';
import { SETTINGS_DEMO } from '../ui/screens/settings-dialog.js';

vi.mock('../core/paths.js', async (real) => (await import('../core/paths-fixture.js')).ownConfig(real));

const ESC = String.fromCharCode(27);
const DOWN = `${ESC}[B`;
const RIGHT = `${ESC}[C`;
const LEFT = `${ESC}[D`;
const answer = (m: string): unknown => (m === 'settings.get' ? SETTINGS_DEMO.view : null);
const screen = (m: Mounted): string => m.frame().join('\n');

/** A mount with the dialog open, its values read. */
const opened = async (): Promise<Mounted> => {
  const m = mount({ answer });
  await settle();
  typeLine(m, '/settings');
  await settle();
  return m;
};

/** Where a word is drawn on the row that says `row`: the dialog's rows repeat words (`on`, `off`) across rows. */
const wordOn = (m: Mounted, row: string, word: string): { readonly row: number; readonly col: number } => {
  const rows = m.frame();
  const y = rows.findIndex((l) => l.includes(row));
  if (y < 0) throw new Error(`no row says ${row}`);
  return { row: y, col: (rows[y] ?? '').indexOf(word, (rows[y] ?? '').indexOf(row) + row.length) };
};

describe('the settings dialog, driven', () => {
  it('≡ settings opens it and shuts it again; /settings <tab> opens that tab', async () => {
    const m = mount({ answer });
    await settle();
    clickOn(m, '≡');
    await settle();
    expect(screen(m)).toContain('Settings · triage');
    clickOn(m, '≡');
    expect(screen(m)).not.toContain('Settings · triage');
    typeLine(m, '/settings models');
    expect(screen(m)).toContain('Chat model');
  });

  it('reads its values from the daemon on opening, and again when a setting moves anywhere (R29)', async () => {
    const m = mount({ answer });
    await settle();
    const before = askedFor(m, 'settings.get').length;
    typeLine(m, '/settings');
    await settle();
    const opening = askedFor(m, 'settings.get').length;
    expect(opening).toBeGreaterThan(before);
    emitted(m, { type: 'settings.changed', what: '/effort', seq: 9, at: 1, repo: '' });
    await settle();
    expect(askedFor(m, 'settings.get').length).toBeGreaterThan(opening);
    expect(screen(m)).toContain('medium');
  });

  it('a click on a choice sets it exactly as ←→ does, and says nothing in the conversation', async () => {
    const byKey = await opened();
    byKey.term.feed(DOWN);
    byKey.term.feed(DOWN);
    byKey.term.feed(RIGHT);
    byKey.app.flush();
    await settle();

    const byClick = await opened();
    const high = wordOn(byClick, 'Effort', 'high');
    click(byClick, high.col, high.row);
    await settle();

    expect(agreed(byClick, byKey, 'settings.set')).toEqual([{ line: '/effort high' }]);
    expect(askedFor(byClick, 'turn.run')).toEqual([]);
  });

  it('a setting pressed is the one the open dialog shows, read again from the daemon that kept it', async () => {
    const b = await offlineFront(), table = new Map(settingsHandlers(b));
    const m = mount({ answer: (method, params) => table.get(method)?.(params).then((r) => (r.ok ? r.value : null)) ?? null });
    const off = b.bus.subscribe((e) => { emitted(m, e); });
    onTestFinished(async () => { off(); await b.stop(); await writeConfig(paths.config, { prefer: {} }); holdSettings({}); });
    await settle();
    typeLine(m, '/settings rules');
    m.term.feed(DOWN);
    await vi.waitFor(() => { expect(screen(m)).toContain('block: agents are told not to add one'); });
    m.term.feed(LEFT);
    await vi.waitFor(() => { expect(screen(m)).toContain('allow: commits carry Briefy’s line'); });
    expect(screen(m)).toContain('Settings · triage');
    // The next press starts from the value now in force, so it takes it back.
    m.term.feed(RIGHT);
    await vi.waitFor(() => { expect(screen(m)).toContain('block: agents are told not to add one'); });
    expect(askedFor(m, 'settings.set')).toEqual([{ setting: { coauthor: 'on' }, here: false }, { setting: { coauthor: 'off' }, here: false }]);
  });

  it('a paste goes into the dialog — a search for the words — never into the composer hidden behind it', async () => {
    const m = await opened();
    m.term.feed(`${ESC}[200~fast mode${ESC}[201~`);
    m.app.flush();
    await settle();
    expect(screen(m)).toContain('⌕ fast mode');
    // Two presses, as a hand makes them: the first gives up the search, the second the dialog. Fed in one breath they
    // are the one key `ESC ESC`, which steps back one level like any other Esc (§6).
    for (const press of [ESC, ESC]) {
      m.term.feed(press);
      m.app.flush();
      await settle();
    }
    expect(screen(m)).not.toContain('Settings · triage');
    expect(screen(m)).not.toContain('fast mode');
  });

  // Task row 127 (the owner, 2026-10-10): "it should show composer inside the modal and not take a user to briefy composer".
  /** The rules tab open on a daemon standing as `o` says, and `merge into` typed: its row, ↵, the branch, ↵. */
  const intoTyped = async (o: Parameters<typeof mount>[0], branch: string): Promise<Mounted> => {
    const m = mount(o);
    await settle();
    typeLine(m, '/settings rules');
    await settle();
    for (const key of [DOWN, DOWN, DOWN, '\r', ...Array.from(branch), '\r']) {
      m.term.feed(key);
      m.app.flush();
      await settle();
    }
    return m;
  };

  it('target branch is typed in its row: the dialog stays, the composer stays empty, the answer is said on the row', async () => {
    const m = await intoTyped({ answer: (method) => (method === 'settings.set' ? 'kept: dev' : answer(method)) }, 'dev');
    expect(askedFor(m, 'settings.set')).toEqual([{ setting: { into: 'dev' }, here: true }]);
    expect(askedFor(m, 'turn.run')).toEqual([]);
    expect(screen(m)).toContain('Settings · triage');
    expect(screen(m)).toContain('kept: dev');
    expect(screen(m)).not.toContain('❯ dev');
  });

  it('a refusal keeps what you typed in the row, with why — never a line in the chat', async () => {
    const m = await intoTyped({ answer, refuse: (method) => (method === 'settings.set' ? 'no branch named nope' : null) }, 'nope');
    expect(screen(m)).toContain('no branch named nope');
    expect(wordOn(m, 'Target branch', 'nope').col).toBeGreaterThan(0);
    expect(askedFor(m, 'turn.run')).toEqual([]);
  });

  it('a click on a tab opens it, and a click on the legend\'s esc closes the dialog', async () => {
    const m = await opened();
    clickOn(m, ' Look ');
    await settle();
    expect(screen(m)).toContain('All windows');
    const esc = findText(m, 'esc close');
    click(m, esc.col, esc.row);
    await settle();
    expect(screen(m)).not.toContain('All windows');
  });
});
