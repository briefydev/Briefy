// A switch onto a CLI with no login to run on was the owner's 403 (task row 113): Enter on the switch form now runs that
// CLI's sign-in first — Briefy's OK on your plan, or its own login — on this terminal, as `+`'s opening runs it, and asks
// the switch again once it is there; a CLI whose agents run on a key takes the key in the form's field; a refusal keeps
// the form, your words and why. The answer is said once, and the form closes on it.
import { describe, expect, it } from 'vitest';
import { openSwitch, switchFromForm } from './switch-form.js';
import { answeredHere } from './local-card.js';
import { sessionOn, until } from './loop-fixture.js';
import type { NewPick } from '../ui/new-form.js';
import type { Program } from '../ui/handover.js';
import { ok, type Result } from '../core/result.js';
import { fakeClient } from '../evals/frame-fixture.js';

const PLAN = { command: 'briefy', args: ['login', 'chatgpt', '--no-restart'], plan: 'your ChatGPT plan' };
const WAITS = { login: 'signs-in', signIn: PLAN, id: 'codex', name: 'Codex' };
const KEYED = { login: 'key', asks: 'a Gemini API key for its rooms', id: 'gemini', name: 'Gemini' };
const SWITCHED = '#7 now on Codex · context kept';
const OFFERS: NewPick['offers'] = [{ id: 'codex', models: [], name: 'Codex', mark: '⬢', login: 'signs-in', signIn: PLAN }, { id: 'gemini', models: [], name: 'Gemini', mark: '◇' }];
const FORM: NewPick = { switching: { taskId: '7', from: 'gemini', room: true }, row: 'cli', on: 'codex', model: 0, effort: 0, offers: OFFERS };

/** A session with the switch form up, whose daemon answers each `task.switch` in turn — a refusal where one is a string
 *  starting `no:` — and a terminal whose sign-in exits with `exit`. */
const rig = (answers: readonly unknown[], o: { readonly exit?: number } = {}) => {
  let n = 0;
  const next = (): unknown => answers[Math.min(n++, answers.length - 1)];
  let last: unknown = null;
  const fake = fakeClient(
    (method) => (method === 'task.switch' ? last : null),
    (method) => {
      if (method !== 'task.switch') return null;
      last = next();
      return typeof last === 'string' && last.startsWith('no:') ? last.slice('no:'.length) : null;
    },
  );
  const s = sessionOn(fake.client, { repo: '/demo' });
  s.patch({ newTask: 'carry on', newPick: FORM });
  const handed: Program[] = [];
  const said: string[] = [];
  const io = { handOver: (p: Program): Promise<Result<number, string>> => { handed.push(p); return Promise.resolve(ok(o.exit ?? 0)); } };
  const d = { call: (): void => undefined, say: (text: string) => { said.push(text); }, changed: (): void => undefined, login: { io, headless: false } };
  return { fake, s, handed, said, d, asked: () => fake.asked.filter((a) => a.method === 'task.switch').map((a) => a.params) };
};

describe('Enter on the switch form (task row 113)', () => {
  it('runs the OK a CLI waits on first, on this terminal, then switches — and closes on the answer', async () => {
    const r = rig([WAITS, SWITCHED]);
    switchFromForm(r.s, r.d, { taskId: '7', adapter: 'codex', note: 'carry on' });
    await until(() => r.s.state().ui.newTask === null);
    expect(r.handed.map((p) => [p.command, ...p.args])).toEqual([['briefy', 'login', 'chatgpt', '--no-restart']]);
    expect(r.asked()).toEqual([{ taskId: '7', adapter: 'codex', note: 'carry on', hands: true }, { taskId: '7', adapter: 'codex', note: 'carry on', hands: true }]);
    expect(r.said).toEqual(['Codex runs here on your ChatGPT plan, not on its own login — allow it once, in your browser; every agent uses it after', SWITCHED]);
  });

  // Task row 122: an agent's switch takes seconds — the box follows it on the agent's row, step by step, and closes once
  // the CLI it went to is up.
  it('follows an agent’s switch on its row and closes once the CLI is up, not at the answer', async () => {
    const r = rig([SWITCHED]);
    const alert = (detail: string, seq: number): void => {
      r.s.event({ type: 'task.alert', taskId: '7', kind: 'room', detail, seq, at: seq, repo: '/demo' });
    };
    r.s.event({ type: 'task.created', taskId: '7', brief: 'agent 7', compiled: null, seq: 1, at: 1, repo: '/demo' });
    alert('switching · 1/3 · closing Gemini', 2);
    switchFromForm(r.s, { call: r.d.call, say: r.d.say, changed: r.d.changed }, { taskId: '7', adapter: 'codex' });
    await until(() => r.s.state().ui.newPick?.stepped?.line === 'switching · 1/3 · closing Gemini');
    alert('switching · 3/3 · starting Codex', 3);
    await until(() => r.asked().length === 1 && r.s.state().ui.newPick?.stepped?.line === 'switching · 3/3 · starting Codex');
    // Its start leaves the row blank, and told nothing to start on, a CLI working is still on its way: Codex works a while
    // before it draws the chat.
    r.s.event({ type: 'task.started', taskId: '7', workerId: 'room-7', adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 4, at: 4, repo: '/demo' });
    await new Promise((done) => setTimeout(done, 250));
    expect(r.s.state().ui.newPick?.opening).toBe(true);
    alert('working · loading', 4);
    await new Promise((done) => setTimeout(done, 250));
    expect([r.s.state().ui.newPick?.opening, r.said]).toEqual([true, []]);
    alert('idle · Ask Codex to do anything', 5);
    await until(() => r.s.state().ui.newTask === null);
    expect(r.said).toEqual([SWITCHED]);
  });

  it('switches nothing where the OK was not given — the form stays, with your words and why', async () => {
    const r = rig([WAITS, SWITCHED], { exit: 130 });
    switchFromForm(r.s, r.d, { taskId: '7', adapter: 'codex', note: 'carry on' });
    await until(() => r.s.state().ui.newPick?.refused !== undefined);
    expect([r.s.state().ui.newPick?.refused, r.s.state().ui.newTask, r.asked()]).toEqual(['sign-in cancelled — nothing switched', 'carry on', [{ taskId: '7', adapter: 'codex', note: 'carry on', hands: true }]]);
  });

  // The first-time walk (2026-11-28): after a sign-in you left, a bare Enter never takes your browser again unasked.
  it('asks on a card before signing in again after a sign-in you left, and not now runs nothing', async () => {
    const r = rig([WAITS, WAITS], { exit: 130 });
    switchFromForm(r.s, r.d, { taskId: '7', adapter: 'codex', note: 'carry on' });
    await until(() => r.s.state().ui.newPick?.refused !== undefined);
    switchFromForm(r.s, r.d, { taskId: '7', adapter: 'codex', note: 'carry on' });
    await until(() => r.s.state().screen.questions.length === 1);
    expect(r.s.state().screen.questions[0]?.options).toEqual(['y', 'n']);
    expect(answeredHere(r.s, { questionId: r.s.state().screen.questions[0]?.questionId, answer: 'n' })).toBe(true);
    await until(() => r.s.state().ui.newPick?.refused === 'not now — nothing switched');
    expect([r.handed.length, r.s.state().screen.questions, r.s.state().ui.newTask]).toEqual([1, [], 'carry on']);
  });

  it('brings up the key field for a CLI whose agents run on a key, and keeps a refusal with your words', async () => {
    const keyed = rig([KEYED]);
    switchFromForm(keyed.s, keyed.d, { taskId: '7', adapter: 'gemini' });
    await until(() => keyed.s.state().ui.newPick?.opening !== true);
    expect(keyed.s.state().ui.newPick?.offers.find((o) => o.id === 'gemini')?.login).toBe('key');
    const refused = rig(['no:#7 is working — one driver at a time: switch it once its turn has ended']);
    switchFromForm(refused.s, refused.d, { taskId: '7', adapter: 'codex' });
    await until(() => refused.s.state().ui.newPick?.refused !== undefined);
    expect([refused.s.state().ui.newPick?.refused, refused.s.state().ui.newTask, refused.s.state().ui.newPick?.switching?.taskId]).toEqual(['#7 is working — one driver at a time: switch it once its turn has ended', 'carry on', '7']);
  });
});

describe('the switch form, opened (task row 116)', () => {
  it('fills in what the task can move to, and asks for the frame that draws it', async () => {
    const s = sessionOn(fakeClient((method) => (method === 'task.offers' ? OFFERS : null)).client, { repo: '/demo' });
    const drawn: (readonly string[])[] = [];
    openSwitch(s, '7', () => { drawn.push((s.state().ui.newPick?.offers ?? []).map((o) => o.id)); });
    await until(() => drawn.length > 0);
    expect(drawn).toEqual([['codex', 'gemini']]);
  });
});
