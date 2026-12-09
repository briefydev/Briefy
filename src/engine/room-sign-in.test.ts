// Sign in on the fly (the owner, 2026-10-05): "a CLI that isn't signed in must never strand the user in a room". Picking
// one with no login runs its own login first — the terminal handed to it, as you, with one line of why — and opens the
// room once it signed in; a login you quit leaves the form as it was, nothing opened. A CLI whose rooms run on a key
// takes it in the form. A room whose CLI shows its login screen anyway signs in on the same login, then opens again.
import { describe, expect, it } from 'vitest';
import { fakeClient } from '../evals/frame-fixture.js';
import { ok, type Result } from '../core/result.js';
import type { Program } from '../ui/handover.js';
import { openForm, openFromForm, openRoomOn } from './room-open.js';
import { headlessHere, signInChatgpt, signInRoom } from './room-sign-in.js';
import { mount, send, sessionOn, until } from './loop-fixture.js';
import { answeredHere } from './local-card.js';

const SIGN_IN = { command: 'codex', args: ['login'], headless: ['login', '--device-auth'] };
const WAITS = { login: 'signs-in', signIn: SIGN_IN, id: 'codex', name: 'Codex' };
/** The bar and the dock's rim under it: the bar is the frame's last rows. */
const BAR_ROWS = 2;
const OPENED = { taskId: '112', signIn: '', mark: '⬢' };
const CLIS = [{ id: 'codex', models: [], name: 'Codex', login: 'signs-in', signIn: SIGN_IN }];

/** A session whose daemon answers each `task.room` in turn, and a terminal whose login exits with `exit`. */
const rig = (rooms: readonly unknown[], o: { readonly exit?: number; readonly headless?: boolean } = {}) => {
  let n = 0;
  const fake = fakeClient((method) => (method === 'room.clis' ? CLIS : method === 'task.room' ? rooms[Math.min(n++, rooms.length - 1)] : method === 'room.signed' ? '' : null));
  const s = sessionOn(fake.client, { repo: '/demo' });
  const handed: Program[] = [];
  const said: string[] = [];
  const calls: string[] = [];
  const io = { handOver: (p: Program): Promise<Result<number, string>> => { handed.push(p); return Promise.resolve(ok(o.exit ?? 0)); } };
  const d = { call: (method: string) => { calls.push(method); }, say: (text: string) => { said.push(text); }, changed: (): void => undefined, login: { io, headless: o.headless === true } };
  return { fake, s, handed, said, calls, d };
};

/** `+`, `fix the login` typed, Enter on Codex. */
const enterOnCodex = (r: ReturnType<typeof rig>): void => {
  openForm(r.s, r.d.changed);
  r.s.patch({ newTask: 'fix the login' });
  openFromForm(r.s, r.d, { cli: 'codex', prompt: 'fix the login' });
};

const roomsAsked = (r: ReturnType<typeof rig>): number => r.fake.calls.filter((c) => c === 'task.room').length;
/** The card a sign-in is asked on, where one is up (`local-card.ts`). */
const card = (r: ReturnType<typeof rig>) => r.s.state().screen.questions[0];
const WHY_OWN = "Codex isn't signed in on this machine — signing in once, every agent uses it after";

/** Enter on Codex, waited on until `done` holds. */
const enteredUntil = async (rooms: readonly unknown[], o: Parameters<typeof rig>[1], done: (r: ReturnType<typeof rig>) => boolean): Promise<ReturnType<typeof rig>> => {
  const r = rig(rooms, o);
  enterOnCodex(r);
  await until(() => done(r));
  return r;
};
/** `/drive codex` on a CLI that waits on its sign-in, up to the card that asks first. */
const drivenToCard = async (o: Parameters<typeof rig>[1] = {}): Promise<ReturnType<typeof rig>> => {
  const r = rig([WAITS, OPENED], o);
  openRoomOn(r.s, r.d, { cli: 'codex' }, { refused: (why) => { r.said.push(why); } });
  await until(() => card(r) !== undefined);
  return r;
};
const attached = (r: ReturnType<typeof rig>): boolean => r.calls.includes('task.attach');
const refused = (r: ReturnType<typeof rig>): boolean => r.s.state().ui.newPick?.refused !== undefined;
/** `/drive` on Codex from a client with no terminal to hand its sign-in: what the opening is refused with. */
const refusedBare = async (waits: unknown): Promise<readonly string[]> => {
  const bare = rig([waits]);
  openRoomOn(bare.s, { call: bare.d.call, say: bare.d.say, changed: bare.d.changed }, { cli: 'codex' }, { refused: (why) => { bare.said.push(why); } });
  await until(() => bare.said.length > 0);
  return bare.said;
};

describe('picking a CLI that is not signed in', () => {
  it('hands the terminal to its own login with one line of why, then opens the room on it', async () => {
    const r = await enteredUntil([WAITS, OPENED], {}, attached);
    expect(r.handed).toEqual([{ command: 'codex', args: ['login'], says: "briefy: Codex isn't signed in on this machine — signing in once, every agent uses it after · ^C cancels, and nothing opens" }]);
    expect(r.said[0]).toBe("Codex isn't signed in on this machine — signing in once, every agent uses it after");
    expect(roomsAsked(r)).toBe(2);
    expect([r.s.state().ui.newTask, r.s.state().ui.attached, r.s.state().ui.focus]).toEqual([null, '112', 'pty']);
  });

  it('runs the code-on-another-device login where no browser here can take the callback', async () => {
    const r = await enteredUntil([WAITS, OPENED], { headless: true }, attached);
    expect(r.handed).toEqual([{ command: 'codex', args: ['login', '--device-auth'], says: "briefy: Codex isn't signed in on this machine — signing in once, every agent uses it after · ^C cancels, and nothing opens" }]);
    expect([headlessHere({ SSH_CONNECTION: '10.0.0.2 5 10.0.0.1 22' }, { remote: false }), headlessHere({}, { remote: true }), headlessHere({}, { remote: false })]).toEqual([true, true, false]);
  });

  it('says it is signing in while the login has the terminal', async () => {
    const r = await enteredUntil([WAITS, OPENED], {}, (x) => x.handed.length > 0);
    expect(r.s.state().ui.newPick?.offers.find((o) => o.id === 'codex')?.login).toBe('signs-in');
  });

  it('a login you quit (^C, or the Esc its own screen takes for one) leaves the form as it was: nothing opened, your words kept', async () => {
    const r = await enteredUntil([WAITS, OPENED], { exit: 130 }, refused);
    expect(r.s.state().ui.newPick?.refused).toBe('sign-in cancelled — nothing opened');
    expect([r.s.state().ui.newTask, r.s.state().ui.newPick?.opening, roomsAsked(r), r.calls]).toEqual(['fix the login', undefined, 1, []]);
  });

  it('a login that failed says so, with how it ended — and opens nothing', async () => {
    const r = await enteredUntil([WAITS, OPENED], { exit: 1 }, refused);
    expect([r.s.state().ui.newPick?.refused, roomsAsked(r)]).toEqual(['codex exited 1 — not signed in — nothing opened', 1]);
  });

  // The first-time walk (2026-11-28): after a sign-in you left, a bare Enter took the browser again, unasked.
  it('asks on a card before an Enter after a sign-in you left runs it again — yes runs it, then the room opens', async () => {
    const r = await enteredUntil([WAITS, WAITS, OPENED], { exit: 130 }, refused);
    openFromForm(r.s, r.d, { cli: 'codex', prompt: 'fix the login' });
    await until(() => card(r) !== undefined);
    expect(r.handed).toHaveLength(1);
    expect(answeredHere(r.s, { questionId: card(r)?.questionId, answer: 'y' })).toBe(true);
    await until(() => attached(r));
    expect([r.handed.length, r.s.state().screen.questions]).toEqual([2, []]);
  });

  it('asks the daemon as a client that hands its terminal over, so the daemon answers the login rather than run one', async () => {
    const r = await enteredUntil([WAITS, OPENED], {}, attached);
    expect(r.fake.asked.filter((a) => a.method === 'task.room').map((a) => a.params)).toEqual([{ cli: 'codex', prompt: 'fix the login', hands: true }, { cli: 'codex', prompt: 'fix the login', hands: true }]);
  });

  it('signs in once: a login still not there afterwards is said, and nothing opens', async () => {
    const r = await enteredUntil([WAITS], {}, refused);
    expect([r.handed.length, roomsAsked(r), r.s.state().ui.newPick?.refused]).toEqual([1, 2, 'still no Codex login on this machine — nothing opened']);
  });

  // The first-time walk (2026-11-28): `/drive codex` left the cockpit for a browser sign-in at once. It asks first, here.
  it('/drive on one: asked first on a card, what and why — yes runs the login, then the room; with no terminal, says how', async () => {
    const r = await drivenToCard();
    expect([card(r)?.text, card(r)?.options, card(r)?.consequences, r.handed]).toEqual([`${WHY_OWN}.\nOpen your browser to sign in now?`, ['y', 'n'], { y: 'opens your browser', n: 'nothing opens' }, []]);
    expect(answeredHere(r.s, { questionId: card(r)?.questionId, answer: 'y' })).toBe(true);
    await until(() => r.calls.includes('task.attach'));
    expect(r.handed).toHaveLength(1);
    expect(await refusedBare(WAITS)).toEqual(["Codex isn't signed in on this machine — signing in once, every agent uses it after — sign in with it once in your own terminal"]);
  });
});

describe('/drive on a CLI that signs in, asked not now', () => {
  it('runs nothing, opens nothing, and says so — no line to send again', async () => {
    const r = await drivenToCard();
    answeredHere(r.s, { questionId: card(r)?.questionId, answer: 'n' });
    await until(() => r.said.includes('not now — nothing opened'));
    expect([r.handed, roomsAsked(r), r.calls, r.s.state().screen.questions]).toEqual([[], 1, [], []]);
  });

  it('names the code on another device where no browser here can take it', async () => {
    const r = await drivenToCard({ headless: true });
    expect([card(r)?.text, card(r)?.consequences?.['y']]).toEqual([`${WHY_OWN}.\nSign in now, with a code you type on another device?`, 'shows a code to type elsewhere']);
  });
});

describe('a CLI whose rooms run on a key', () => {
  const KEYED = { login: 'key', asks: 'a Gemini API key for its rooms', id: 'gemini', name: 'Gemini' };

  it('the form’s Enter sends the key with the opening — kept, the room opens', async () => {
    const r = rig([OPENED]);
    openForm(r.s, r.d.changed);
    openFromForm(r.s, r.d, { cli: 'gemini', prompt: '', key: 'AIzaKEY' });
    await until(() => r.calls.includes('task.attach'));
    expect(r.fake.asked.find((a) => a.method === 'task.room')?.params).toEqual({ cli: 'gemini', prompt: '', key: 'AIzaKEY', hands: true });
  });

  it('with none given: the form goes to its key field — nothing handed over, nothing opened', async () => {
    const r = rig([KEYED]);
    openForm(r.s, r.d.changed);
    openFromForm(r.s, r.d, { cli: 'gemini', prompt: '' });
    await until(() => r.s.state().ui.newPick?.opening !== true);
    expect([r.handed, r.calls]).toEqual([[], []]);
  });

  it('/drive on one opens the + form on it, whose hidden field takes the key', async () => {
    const r = rig([KEYED]);
    openRoomOn(r.s, r.d, { cli: 'gemini' }, { refused: (why) => { r.said.push(why); }, keyed: (waits) => void openForm(r.s, r.d.changed, waits.id) });
    await until(() => r.s.state().ui.newPick?.on === 'gemini');
    expect([r.s.state().ui.newTask, r.handed]).toEqual(['', []]);
  });
});

describe('a room whose CLI shows its login screen anyway', () => {
  it('ctrl+q l: its CLI’s own login, then the room again on it, the keys back on it', async () => {
    const r = rig([]);
    r.s.event({ type: 'task.created', taskId: '110', brief: 'Codex · yours to drive', compiled: null, seq: 1, at: 1, repo: '/demo' });
    r.s.event({ type: 'task.started', taskId: '110', workerId: 'w110', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at: 2, repo: '/demo' });
    r.s.patch({ attached: '110', prompting: true, focus: 'input' });
    await signInRoom(r.s, { ...r.d.login, say: (text) => { r.said.push(text); } }, '110');
    expect(r.handed).toEqual([{ command: 'codex', args: ['login'], says: "briefy: Codex isn't signed in on this machine — signing in once, every agent uses it after · ^C cancels, and nothing opens" }]);
    expect(r.fake.asked.find((a) => a.method === 'room.signed')?.params).toEqual({ taskId: '110' });
    expect([r.s.state().ui.prompting, r.said.at(-1)]).toEqual([false, 'signed in — #110 opens again on it, and every agent after']);
  });
});

// Task row 111: Codex's sign-in is Briefy's OK on your plan — the terminal's line said "isn't signed in" to someone signed in to it.
describe('picking a CLI whose sign-in is Briefy’s OK on a plan', () => {
  const PLAN = { command: 'briefy', args: ['login', 'chatgpt', '--no-restart'], plan: 'your ChatGPT plan' };
  const ON_PLAN = { ...WAITS, signIn: PLAN };
  const WHY = 'Codex runs here on your ChatGPT plan, not on its own login — allow it once, in your browser; every agent uses it after';

  it('hands the terminal to that OK with the plan named, never a login you lack', async () => {
    const r = await enteredUntil([ON_PLAN, OPENED], {}, attached);
    expect(r.handed).toEqual([{ command: 'briefy', args: PLAN.args, says: `briefy: ${WHY} · ^C cancels, and nothing opens` }]);
    expect(r.said[0]).toBe(WHY);
  });

  it('an OK still missing after it, or no terminal to give it on, is said as the OK', async () => {
    const r = await enteredUntil([ON_PLAN], {}, refused);
    expect(r.s.state().ui.newPick?.refused).toBe('still no OK for Codex on your ChatGPT plan — nothing opened');
    expect(await refusedBare(ON_PLAN)).toEqual(['Codex runs here on your ChatGPT plan, not on its own login — + in Briefy on a terminal asks your OK, once, for every agent']);
  });
});

// Task row 107: Briefy's own ChatGPT sign-in ran from another terminal only. It takes this one, as a room's sign-in does.
describe('/chatgpt sign in', () => {
  it('runs the sign-in Codex’s offer names, here, and says what runs on it now', async () => {
    const r = rig([]);
    await signInChatgpt(r.s, { ...r.d.login, say: (text) => { r.said.push(text); } });
    expect(r.handed.map((p) => [p.command, p.args])).toEqual([[SIGN_IN.command, SIGN_IN.args]]);
    expect(r.said.at(-1)).toBe('signed in to your ChatGPT plan — Codex runs on it now: its agents, and its rows in /model for the chat and your tasks');
  });

  it('says so, and changes nothing, where the sign-in was left', async () => {
    const r = rig([], { exit: 130 });
    await signInChatgpt(r.s, { ...r.d.login, say: (text) => { r.said.push(text); } });
    expect(r.said.at(-1)).toBe('sign-in cancelled');
  });
});

// The whole client, as your hands drive it: the room's row says its CLI is not signed in, and `ctrl+q` then `l` hand the
// terminal to the CLI's own login and open the room again on it. The bar says the fact, not the key (slice 6a, design
// #286): the chord is the `?` overlay's, and it does what it did.
describe('the bar over a room whose CLI lapsed', () => {
  it('says not signed in, names no key, and ctrl+q l signs in, then opens the room again', async () => {
    const m = mount({}, (method) => (method === 'task.room' ? OPENED : method === 'room.clis' ? CLIS : method === 'room.signed' ? '' : null));
    send(m.term, '/drive codex');
    await until(() => m.fake.calls.includes('task.attach'));
    const at = 1_788_080_273_000;
    m.fake.emit({ type: 'task.created', taskId: '112', brief: 'Codex · yours to drive', compiled: null, seq: 1, at, repo: 'demo' });
    m.fake.emit({ type: 'task.started', taskId: '112', workerId: 'w112', adapter: 'codex', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at, repo: 'demo' });
    m.fake.emit({ type: 'task.alert', taskId: '112', kind: 'room', detail: 'not signed in', seq: 3, at: at + 1, repo: 'demo' });
    // The bar is the frame's last rows: the room's own row in the sidebar says `not signed in` too.
    const bar = (): string => m.frame().split('\n').slice(-BAR_ROWS).join('\n');
    await until(() => bar().includes('not signed in'));
    expect(bar()).not.toContain('ctrl+q');
    m.term.feed('\x11');
    await until(() => m.frame().includes('Message'));
    m.term.feed('l');
    await until(() => m.fake.calls.includes('room.signed'));
    expect(m.term.handedOver).toEqual([{ command: 'codex', args: ['login'], says: "briefy: Codex isn't signed in on this machine — signing in once, every agent uses it after · ^C cancels, and nothing opens" }]);
    expect(m.fake.asked.find((a) => a.method === 'room.signed')?.params).toEqual({ taskId: '112' });
  });
});
