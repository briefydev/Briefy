// A pick, through the real client: what it sends, what it asks for afterwards, and whether the dialog is
// still there when it lands. A picker that closed on the pick would look as if it had not saved: what was saved could
// only be seen by reopening it.
import { describe, expect, it } from 'vitest';
import { mount, until } from './loop-fixture.js';
import { mount as drive, settle } from './drive-fixture.js';
import { frontList } from '../evals/frame-fixture.js';
import type { FrontListResult } from '../core/rpc.js';
import { SHOWN_ROLES } from '../core/roles.js';
import { asStamped } from '../core/events.js';
import { CHAT_UNCHOSEN } from '../providers/logins.js';

const FRONTS: FrontListResult = frontList();
/** What the daemon answers once `worker` has been set to the second row. */
const AFTER: FrontListResult = frontList({ worker: 'v:big', by: 'chosen for this role' });

/** Everything the frame says about the picker: its title, and the row each candidate is on. */
const shown = (frame: () => string): { readonly title: string; readonly small: string; readonly big: string } => {
  const rows = frame().split('\n');
  return { title: frame(), small: rows.find((l) => l.includes('small')) ?? '', big: rows.find((l) => l.includes('big')) ?? '' };
};

/** A client with the picker open, `/model` typed the way a developer opens it; `answer` is what the daemon says
 *  to `front.list` from then on. */
const opened = async (answer: (method: string) => unknown): Promise<ReturnType<typeof mount>> => {
  const mounted = mount({ fronts: FRONTS }, answer);
  await until(() => mounted.frame() !== '');
  mounted.term.feed('/model\r');
  mounted.app.flush();
  return mounted;
};

/** Every line sent to the chat, as it was sent. */
const sentLines = (fake: ReturnType<typeof mount>['fake']): readonly unknown[] => fake.asked.filter((a) => a.method === 'turn.run').map((a) => a.params);

/** Enter on the typed line, waited on until it is sent. */
const enter = async ({ fake, term }: Pick<ReturnType<typeof mount>, 'fake' | 'term'>): Promise<void> => {
  term.feed('\r');
  await until(() => sentLines(fake).length > 0);
};

/** The folder the driven client stands in: another folder's events are not its own. */
const HERE = '/r/triage';
/** The same with the client's own state in reach. */
const driven = async (answer: (method: string) => unknown): Promise<ReturnType<typeof drive> & { readonly screen: () => string }> => {
  const it = drive({ fronts: FRONTS, answer }), screen = (): string => it.frame().join('\n');
  await until(() => screen() !== '');
  it.term.feed('/model\r');
  it.app.flush();
  return { ...it, screen };
};

describe('picking the chat’s model while it answers', () => {
  it('sends the choice behind the running answer, says so, and keeps its tick over a list read before it is made', async () => {
    const made = Promise.withResolvers<string>();
    let on = 'v:small';
    const now = (): FrontListResult => ({ ...FRONTS, fronts: FRONTS.fronts.map((f) => ({ ...f, selected: f.id === on })) });
    const { fake, term, app, screen } = await driven((method) => (method === 'front.list' ? now() : method === 'front.select' ? made.promise : null));
    const reads = (): number => fake.calls.filter((m) => m === 'front.list').length;
    fake.emit(asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why is it red' }, { seq: 1, repo: HERE }));
    await until(() => app.state().screen.busy);
    const before = reads();
    term.feed('2');
    await until(() => fake.calls.includes('front.select'));
    expect(fake.asked.find((a) => a.method === 'front.select')?.params).toEqual({ id: 'v:big', queued: true });
    const said = (): boolean => JSON.stringify(app.state().screen.lines).includes('big answers next, after this answer');
    expect(said()).toBe(true);
    // The daemon's list still names the model that answers now.
    fake.emit(asStamped({ type: 'models.discovered', models: 3, asked: '2026-09-16T00:00:00.000Z' }, { seq: 2, repo: HERE }));
    await until(() => reads() > before);
    await settle();
    expect(shown(screen).big).toContain('✔');
    expect(shown(screen).small).not.toContain('✔');
    on = 'v:big';
    const waited = reads();
    made.resolve('Chat model is now big');
    await until(() => reads() > waited);
    await settle();
    expect(shown(screen).big).toContain('✔');
    app.quit();
  });

  it.each([false, true])('says nothing of a next answer where none is under way, a line waiting on the card for its model: %s', async (waits) => {
    const { fake, term, app } = await driven((method) => (method === 'front.list' ? FRONTS : null));
    if (waits) {
      fake.emit(asStamped({ type: 'turn.doing', turnId: 't1', text: '', before: true }, { seq: 1, repo: HERE }));
      fake.emit(asStamped({ type: 'question.asked', questionId: 'chat-1', text: 'Which model should provide chat for this repo?', options: ['small'], kind: 'question' }, { seq: 2, repo: HERE }));
      await until(() => app.state().screen.questions.length === 1);
    }
    term.feed('2');
    await until(() => fake.calls.includes('front.list'));
    expect(JSON.stringify(app.state().screen.lines)).not.toContain('answers next');
    app.quit();
  });
});

describe('picking a model for a role', () => {
  it('sends role.set with the role and the row, refetches, and leaves the dialog open with the tick moved', async () => {
    // Tab moves who the picker is for; `2` takes the second row.
    const { fake, term, app, frame } = await opened((method) => (method === 'front.list' ? AFTER : null));
    // One Tab per role the picker passes on the way, counted from the table rather than typed as a number: a
    // role added to `ROLES` moves every tab after it, and a test that pinned the count would fail for the one
    // reason that is not a defect.
    for (let i = 0; i < SHOWN_ROLES.indexOf('worker'); i += 1) term.feed('\t');
    app.flush();
    // Before the pick the tick is on what `worker` follows, which is the front's own row.
    const was = shown(frame);
    expect(was.title).toContain('model for worker');
    expect(was.small).toContain('✔');
    term.feed('2');
    await until(() => fake.calls.includes('front.list'));
    app.flush();
    expect(fake.asked.find((a) => a.method === 'role.set')?.params).toEqual({ role: 'worker', id: 'v:big' });
    // Still on screen, and the tick has moved to the picked row with the rule that decided it.
    const now = shown(frame);
    expect(now.title).toContain('model for worker');
    expect(now.big).toContain('✔');
    expect(now.big).toMatch(/✔\s+chosen/u);
    expect(now.small).not.toContain('✔');
    app.quit();
  });

  it('signs in from a row that waits on it, then lists that row ready in the open picker', async () => {
    const plan = { billing: 'plan' as const, plan: 'ChatGPT' }, task = { ...FRONTS.fronts[1], id: 'codex-thread:cli', model: 'cli', mark: '', short: 'Codex', quota: 'plan' as const, priced: false, selected: false };
    const listed = ({ signedIn }: { readonly signedIn: boolean }): FrontListResult => ({ ...FRONTS, fronts: [...FRONTS.fronts, { ...task, taskOnly: signedIn ? 'ready' : 'sign-in', login: { signedIn, ...plan } }] });
    const box: { signedIn: () => boolean } = { signedIn: () => false };
    const { fake, term, app, frame } = mount({ fronts: listed({ signedIn: false }) }, (method) => (method === 'front.list' ? listed({ signedIn: box.signedIn() }) : method === 'room.clis' ? [{ id: 'codex', models: [], name: 'Codex', login: 'signs-in', signIn: { command: 'briefy', args: ['login', 'chatgpt'] } }] : null));
    box.signedIn = () => term.handedOver.length > 0;
    await until(() => frame() !== '');
    term.feed('/model\r');
    app.flush();
    for (let i = 0; i < SHOWN_ROLES.indexOf('worker'); i += 1) term.feed('\t');
    expect(frame()).toContain('needs a ChatGPT');
    term.feed('3');
    await until(() => term.handedOver.length > 0 && !frame().includes('needs a ChatGPT'));
    expect(term.handedOver.map((p) => [p.command, p.args])).toEqual([['briefy', ['login', 'chatgpt']]]);
    expect(frame()).toContain('model for worker');
    expect(frame()).toMatch(/3\. Codex\s+ChatGPT plan/u);
    expect(fake.calls.filter((m) => m === 'role.set' || m === 'front.select')).toEqual([]);
    app.quit();
  });

  it('the first-run picker still closes on its pick — it exists to choose the front', async () => {
    const { term, app, frame } = mount({ fronts: { ...FRONTS, chosen: false } });
    await until(() => frame() !== '');
    expect(frame()).toContain('welcome to briefy');
    term.feed('2');
    app.flush();
    expect(frame()).not.toContain('welcome to briefy');
    app.quit();
  });

  // The live walk on 81ca9b5a: the first line in a new folder, sent by the pick, was not in the history after a stop.
  it('sends the line typed at the first-run picker once, and keeps it once for ↑ after a stop', async () => {
    const { fake, term, app, frame } = drive({ fronts: { ...FRONTS, chosen: false } });
    await until(() => frame().length > 0);
    term.feed('add a stats');
    app.flush();
    await enter({ fake, term });
    term.feed('\x1b');
    app.flush();
    term.feed('\x1b');
    app.flush();
    expect(sentLines(fake)).toEqual([{ input: 'add a stats' }]);
    expect(app.state().editor.history.filter((h) => h === 'add a stats')).toHaveLength(1);
    expect(app.state().editor.text).toBe('');
    app.quit();
  });

  it.each([{ cols: 200, rows: 50 }, { cols: 80, rows: 24 }])('closes on Esc at $cols columns with nothing chosen, stays closed, and the typed line still goes on Enter', async (size) => {
    const unchosen: FrontListResult = { ...FRONTS, chosen: false, fronts: FRONTS.fronts.map((f) => ({ ...f, selected: false })) };
    const { fake, term, app, frame } = drive({ size, fronts: unchosen, welcome: { found: [CHAT_UNCHOSEN] }, answer: (method) => (method === 'front.list' ? unchosen : null) });
    const screen = (): string => frame().join('\n');
    const chose = (): readonly string[] => fake.calls.filter((m) => m === 'front.select' || m === 'role.set');
    await until(() => frame().length > 0);
    expect(screen()).toContain('welcome to briefy');
    expect(screen()).toContain('esc close');
    term.feed('add a stats');
    app.flush();
    term.feed('\x1b');
    await until(() => !app.state().ui.picking);
    expect(screen()).not.toContain('esc close');
    expect(screen()).toContain('ready: chat: your first line asks');
    expect(app.state().editor.text).toBe('add a stats');
    // The list read again behind it, still with nothing chosen, opens nothing.
    const reads = fake.calls.filter((m) => m === 'front.list').length;
    fake.emit(asStamped({ type: 'models.discovered', models: 3, asked: '2026-09-16T00:00:00.000Z' }, { seq: 9 }));
    await until(() => fake.calls.filter((m) => m === 'front.list').length > reads);
    await settle();
    expect(app.state().ui.picking).toBe(false);
    expect(chose()).toEqual([]);
    await enter({ fake, term });
    expect(sentLines(fake)).toEqual([{ input: 'add a stats' }]);
    expect(chose()).toEqual([]);
    app.quit();
  });
});

describe('a sign-in answered what it offers while the picker was open (2026-09-16, R29)', () => {
  it('the client reads the list again and the new row is drawn, without a key being pressed', async () => {
    // The daemon's list grew by one row once discovery landed: what `front.list` answers from then on.
    const grown: FrontListResult = { ...FRONTS, fronts: [...FRONTS.fronts, { id: 'v:astra', model: 'astra', mark: '', short: 'astra', quota: 'plan', priced: false, selected: false }] };
    let landed = false;
    const { fake, app, frame } = await opened((method) => (method === 'front.list' && landed ? grown : null));
    expect(frame()).toContain('model for briefy');
    expect(frame()).not.toContain('astra');
    landed = true;
    fake.emit(asStamped({ type: 'models.discovered', models: 3, asked: '2026-09-16T00:00:00.000Z' }, { seq: 9 }));
    await until(() => fake.calls.includes('front.list'));
    await until(() => frame().includes('astra'));
    expect(frame()).toContain('astra');
    expect(frame()).toContain('model for briefy');
    app.quit();
  });
});

describe('a pick a vendor retired, moved (task row 63)', () => {
  it('is said once, in the conversation, with the list it came with', async () => {
    const { fake, app, frame } = mount({ fronts: FRONTS }, () => null);
    await until(() => frame() !== '');
    fake.emit(asStamped({ type: 'models.discovered', models: 3, asked: '2026-10-14T19:00:00.000Z', moved: 'gpt-5.5 retired · your picks now use gpt-6.1-sol' }, { seq: 9 }));
    await until(() => frame().includes('gpt-6.1-sol'));
    // Wrapped at the pane's width: the words, then the model on the next row.
    expect(frame()).toContain('gpt-5.5 retired · your picks now use');
    app.quit();
  });
});
