// The machine's folder picker is modal (owner, 2026-09-24: "i want a picker like when everything gets blocked
// when a picker is opened"). Driven through the whole client on a fake terminal, with the dialog itself mocked:
// while it is out the cockpit says so and nothing typed, pasted or clicked reaches it; Esc takes it down.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, send, sgrReport, THERE, until } from './loop-fixture.js';
import type { Picked, PickerDeps } from './picker.js';

/** The dialog, as the test holds it: every call made, and how to answer the one that is out. */
const dialog: { calls: PickerDeps[]; answer: (p: Picked) => void } = { calls: [], answer: () => undefined };

vi.mock('./picker.js', async (actual) => ({
  ...(await actual<typeof import('./picker.js')>()),
  // A dialog that stays up until the test answers it — or until its signal takes it down, which is a cancel.
  pickFolder: (deps: PickerDeps): Promise<Picked> =>
    new Promise((resolve) => {
      dialog.calls.push(deps);
      dialog.answer = resolve;
      deps.signal?.addEventListener('abort', () => { resolve({ kind: 'cancelled' }); });
    }),
}));

const NOTICE = 'Choose a folder in the picker window.';
const ESC = '\u001b';
/** A left press and its release. */
const click = (col: number, row: number): string => `${sgrReport(0, col, row)}${sgrReport(0, col, row, 'm')}`;

/** The client, with the picker opened the way a bare `/repo add` opens it, and its dialog up. */
const opened = async (): Promise<ReturnType<typeof mount>> => {
  const m = mount();
  send(m.term, '/repo add');
  await until(() => m.frame().includes(NOTICE));
  return m;
};

describe('adding a repo through the machine’s folder picker', () => {
  beforeEach(() => {
    dialog.calls = [];
  });

  it('holds the cockpit while the picker is out: a dialog says so, and no key, paste or click gets through', async () => {
    const { term, frame } = await opened();
    expect(dialog.calls).toHaveLength(1);
    expect(frame()).toContain('add repo');
    term.feed('hello');
    term.feed('\u001b[200~pasted\u001b[201~');
    term.feed(click(40, 20));
    expect(frame()).not.toContain('hello');
    expect(frame()).not.toContain('pasted');
    expect(frame()).toContain(NOTICE);
    // Enter under the picker files nothing and opens no second picker.
    term.feed('\r');
    expect(dialog.calls).toHaveLength(1);
  });

  it('Esc takes the picker down, and the cockpit takes keys again', async () => {
    const { term, frame } = await opened();
    term.feed(ESC);
    await until(() => !frame().includes(NOTICE));
    expect(dialog.calls[0]?.signal?.aborted).toBe(true);
    term.feed('hello');
    expect(frame()).toContain('hello');
  });

  it('a folder chosen in the picker is added, and the cockpit comes back', async () => {
    const { fake, term, frame } = await opened();
    const before = fake.calls.length;
    dialog.answer({ kind: 'chosen', path: '/work/p-map' });
    await until(() => !frame().includes(NOTICE));
    await until(() => fake.calls.length > before);
    term.feed('hello');
    expect(frame()).toContain('hello');
  });
});

// Task row 127 (the owner, 2026-10-10: "it should show composer inside the modal and not take a user to briefy composer"):
// with the daemon on another machine, the picker would show this machine's folders — a box asks for a path there instead
// of leaving `/repo add ` in the composer to finish.
describe('adding a repo when the daemon runs on another machine', () => {
  it('opens a box asking for a path there, with the composer left empty, and adds what is typed as the picker would', async () => {
    dialog.calls = [];
    const m = mount({ there: THERE });
    send(m.term, '/repo add');
    await until(() => m.frame().includes('add a folder on box'));
    expect(m.frame()).toContain('add a folder on box');
    expect(dialog.calls).toEqual([]);
    expect(m.frame()).not.toContain('❯ /repo add');
    // An empty Enter says what it wants and sends nothing.
    m.term.feed('\r');
    await until(() => m.frame().includes("type a folder's path on box"));
    expect(m.frame()).toContain("type a folder's path on box");
    expect(m.fake.calls).not.toContain('repo.attach');
    for (const ch of '/srv/app') m.term.feed(ch);
    m.term.feed('\r');
    // …the line the picker runs with the folder it was given: the folder is attached, on that machine.
    await until(() => m.fake.calls.includes('repo.attach'));
    expect(m.fake.asked.filter((a) => a.method === 'repo.attach').map((a) => JSON.stringify(a.params))).toEqual([expect.stringContaining('/srv/app')]);
    expect(m.frame()).not.toContain('add a folder on box');
  });
});
