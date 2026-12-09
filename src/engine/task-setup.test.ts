// Drive the actual terminal input, frame and pointer: a key card over a worker, and + → key → model → draft.
import { describe, expect, it } from 'vitest';
import { mount, sgrReport, taskStarted, until } from './loop-fixture.js';
import { frontList } from '../evals/frame-fixture.js';
import { asStamped } from '../core/events.js';
import { KEYS } from '../providers/keys.js';

type Mounted = ReturnType<typeof mount>;
const SECRET = 'sk-test-synthetic-only';
const SPEC = KEYS[0];
if (SPEC === undefined) throw new Error('a provider offers a key');
const FRONTS = { ...frontList(), keys: [{ vendor: SPEC.vendor, name: SPEC.name, state: 'none' as const, source: '' as const }] };
const KEY_CARD = { questionId: 'key-1', text: `Paste your ${SPEC.name}\nFrom ${SPEC.make}`, options: [], kind: 'question' as const, secret: true as const };

const click = (m: Mounted, word: string): void => {
  const lines = m.frame().split('\n');
  const row = lines.findIndex((line) => line.includes(word));
  expect(row, `${word} missing from frame:\n${m.frame()}`).toBeGreaterThanOrEqual(0);
  const col = (word === '+' ? lines[row]?.lastIndexOf(word) ?? 0 : lines[row]?.indexOf(word) ?? 0) + (word === '+' ? 0 : 1);
  m.term.feed(sgrReport(0, col, row));
  m.term.feed(sgrReport(0, col, row, 'm'));
  m.app.flush();
};

const ask = (m: Mounted): void => { m.fake.emit(asStamped({ type: 'question.asked', ...KEY_CARD }, { seq: 3, repo: 'demo' })); m.app.flush(); };
const hidesSecret = (m: Mounted): void => { expect(m.frame()).not.toContain(SECRET); };
const beginDraft = async (m: Mounted, text: string): Promise<void> => {
  await until(() => m.frame() !== '');
  click(m, '+');
  m.term.feed(text);
};
/** ↵ on the box, and whether it filed a turn holding `text`. */
const enterFiles = (m: Mounted, text: string): boolean => {
  m.term.feed('\r');
  return m.fake.asked.some((a) => a.method === 'turn.run' && JSON.stringify(a.params).includes(text));
};
const paste = (m: Mounted): void => { m.term.feed(`\u001b[200~${SECRET}\u001b[201~`); m.app.flush(); };

/** The app with no key saved. */
const keyless = (): Mounted => mount({ fronts: FRONTS }, (method) => method === 'front.list' ? FRONTS : method === 'room.clis' ? [] : null);
/** Its first frame is up. */
const drawn = async (m: Mounted): Promise<void> => { await until(() => m.frame() !== ''); };

describe('API setup on the actual terminal', () => {
  for (const save of ['Enter', 'Save'] as const) {
    it(`${save} answers the secret card over a selected worker, once, without echoing the key`, async () => {
      const m = mount({ fronts: FRONTS });
      try {
        await until(() => m.frame() !== '');
        for (const event of taskStarted({ taskId: '164', workerId: 'w164', repo: 'demo', brief: 'existing work' })) m.fake.emit(event);
        ask(m);
        paste(m);
        hidesSecret(m);
        if (save === 'Enter') m.term.feed('\r'); else click(m, 'Save');
        await until(() => m.fake.calls.includes('question.answer'));
        expect(m.fake.asked.filter((a) => a.method === 'question.answer').map((a) => a.params)).toEqual([{ questionId: 'key-1', answer: SECRET, repo: 'demo' }]);
        expect(m.frame()).not.toContain(`Paste your ${SPEC.name}`);
        hidesSecret(m);
      } finally { m.app.quit(); }
    });
  }

  // The capsule (2026-10-13): Briefy with no key says so on its status line, and taking it opens the key flow.
  it('Esc leaves key setup, then the picker, with the task draft still in +', async () => {
    const m = keyless();
    try {
      await beginDraft(m, 'fix the login');
      expect(m.frame()).toContain('needs a key ›');
      click(m, 'needs a key ›');
      expect(m.fake.asked.some((a) => a.method === 'turn.run' && JSON.stringify(a.params).includes(`/key ${SPEC.vendor} pick`))).toBe(true);
      ask(m);
      paste(m);
      m.term.feed('\u001b');
      await until(() => m.fake.calls.includes('question.answer'));
      expect(m.fake.asked.find((a) => a.method === 'question.answer')?.params).toEqual({ questionId: 'key-1', answer: '', repo: 'demo' });
      expect(m.frame()).toContain('worker for new tasks');
      m.term.feed('\u001b');
      await until(() => m.frame().includes('◆ Briefy ⌄'));
      expect(m.frame()).toContain('fix the login');
      // No key was saved: Enter on Briefy still asks for one rather than filing work it cannot run.
      expect(enterFiles(m, 'fix the login')).toBe(false);
      hidesSecret(m);
    } finally { m.app.quit(); }
  });

  it('a key half typed goes with its card when the form is opened over it, into no line and no turn', async () => {
    const m = keyless();
    try {
      await drawn(m);
      ask(m);
      paste(m);
      m.term.feed('\u001bOQ');
      m.app.flush();
      hidesSecret(m);
      m.term.feed('\u001b');
      m.app.flush();
      m.term.feed('\r');
      m.app.flush();
      hidesSecret(m);
      expect(m.fake.asked.some((a) => JSON.stringify(a.params ?? null).includes(SECRET))).toBe(false);
    } finally { m.app.quit(); }
  });

  for (const end of ['\r', '\u001b', 'elsewhere'] as const) {
    it(`a line typed before the card is no part of the key, and is back when it goes: ${JSON.stringify(end)}`, async () => {
      const m = keyless();
      try {
        await drawn(m);
        m.term.feed('fix the login');
        ask(m);
        paste(m);
        if (end === 'elsewhere') m.fake.emit(asStamped({ type: 'question.answered', questionId: 'key-1', answer: '•••' }, { seq: 4, repo: 'demo' }));
        else m.term.feed(end);
        await until(() => m.frame().includes('fix the login'));
        hidesSecret(m);
        const answers = m.fake.asked.filter((a) => a.method === 'question.answer').map((a) => a.params);
        expect(answers).toEqual(end === 'elsewhere' ? [] : [{ questionId: 'key-1', answer: end === '\r' ? SECRET : '', repo: 'demo' }]);
        // Put-away lines, kills and undo: none brings the key back, and Enter sends the line alone.
        m.term.feed('\u0013\u0013\u0019\u001f\u001f');
        hidesSecret(m);
        m.term.feed('\r');
        await until(() => m.fake.calls.includes('turn.run'));
        expect(m.fake.asked.filter((a) => a.method === 'turn.run').map((a) => a.params)).toEqual([{ input: 'fix the login' }]);
      } finally { m.app.quit(); }
    });
  }

  it('←→ on the status line choose only the worker model, and the draft stays', async () => {
    const keyed = { ...frontList(), fronts: [...frontList().fronts, { id: 'a:opus', model: 'opus', mark: '', short: 'opus', quota: 'api' as const, priced: true, selected: false }, { id: 'a:sonnet', model: 'sonnet', mark: '', short: 'sonnet', quota: 'api' as const, priced: true, selected: false }], keys: [{ vendor: SPEC.vendor, name: SPEC.name, state: 'on' as const, source: 'sealed' as const }] };
    const fronts = { ...keyed, roles: keyed.roles.map((r) => (r.role === 'worker' ? { ...r, front: 'a:opus' } : r)) };
    const after = { ...fronts, roles: fronts.roles.map((r) => (r.role === 'worker' ? { ...r, front: 'a:sonnet', by: 'chosen for this role' } : r)) };
    const m = mount({ fronts }, (method) => method === 'front.list' ? after : method === 'room.clis' ? [] : null);
    try {
      await beginDraft(m, 'build the report');
      expect(m.frame()).toContain('‹ opus ›');
      m.term.feed('\u001b[B');
      m.term.feed('\u001b[C');
      await until(() => m.fake.calls.includes('role.set'));
      expect(m.fake.asked.find((a) => a.method === 'role.set')?.params).toEqual({ role: 'worker', id: 'a:sonnet' });
      expect(m.fake.calls).not.toContain('front.select');
      await until(() => m.frame().includes('‹ sonnet ›'));
      expect(m.frame()).toContain('build the report');
      expect(enterFiles(m, 'build the report')).toBe(true);
    } finally { m.app.quit(); }
  });
});
