// The Slack door's network half (plan step 2c), over a scripted Slack, a socket of the test's and a daemon by script:
// shut while anything is missing; open, it pairs the one person who sends its code, and only they drive it.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { bootHarness } from '../harness/fixture.js';
import type { Client } from '../ui/client.js';
import { closeSlack, ensureSlack, SLACK_APP, SLACK_BOT, type Dial, type OpenSocket, type SlackDeps } from './slack.js';
import { slackSaid } from './slack-said.js';

const settle = (): Promise<void> => new Promise((done) => { setTimeout(done, 10); });
const sentShape = z.record(z.string(), z.unknown());

/** Slack, a socket and the daemon, each by script, and everything each was told. */
const rig = (o: { readonly tokens: boolean; readonly folder: string; /** What the daemon says to an answer it does not take. */ readonly refuse?: string }): { readonly store: ReturnType<typeof bootHarness>['store']; readonly deps: SlackDeps; readonly api: { readonly method: string; readonly body: Record<string, unknown> }[]; readonly acks: string[]; readonly calls: { readonly method: string; readonly params: unknown }[]; readonly hear: (m: unknown) => void; readonly bus: ReturnType<typeof createBus>; readonly slack: { now: { folder: string; user: string; channel: string } } } => {
  const h = bootHarness();
  if (o.tokens) {
    h.store.keepDoor(SLACK_BOT, 'xoxb-bot', 1);
    h.store.keepDoor(SLACK_APP, 'xapp-app', 1);
  }
  const api: { method: string; body: Record<string, unknown> }[] = [];
  const dial: Dial = (url, init) => {
    const method = (typeof url === 'string' ? url : '').split('/').at(-1) ?? '';
    api.push({ method, body: sentShape.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}')) });
    return Promise.resolve(Response.json(method === 'apps.connections.open' ? { ok: true, url: 'wss://socket.test' } : { ok: true }));
  };
  const acks: string[] = [];
  const ears: { message: (data: string) => void } = { message: () => undefined };
  const socket: OpenSocket = (_url, on) => {
    ears.message = on.message;
    return { send: (data) => { acks.push(data); }, close: () => undefined };
  };
  const bus = createBus();
  const calls: { method: string; params: unknown }[] = [];
  const client: Client = { call: (method, params) => Promise.resolve((calls.push({ method, params }), method === 'question.answer' && o.refuse !== undefined ? err(o.refuse) : ok(method === 'repo.attach' ? { repo: '/r', folder: '', note: '' } : {}))), attach: () => undefined, onEvent: (l) => bus.subscribe(l), close: () => undefined };
  const slack = { now: { folder: o.folder, user: '', channel: '' } };
  const deps: SlackDeps = { store: h.store, slack: { read: () => Promise.resolve(slack.now), write: (s) => { slack.now = s; return Promise.resolve(); } }, front: () => Promise.resolve(ok(client)), log: () => undefined, dial, socket };
  return { store: h.store, deps, api, acks, calls, hear: (m) => { ears.message(JSON.stringify(m)); }, bus, slack };
};

const dm = (id: string, user: string, text: string): unknown => ({ type: 'events_api', envelope_id: id, payload: { event: { type: 'message', channel_type: 'im', channel: 'D1', user, text } } });
const press = (id: string, user: string, value: string): unknown => ({ type: 'interactive', envelope_id: id, payload: { type: 'block_actions', user: { id: user }, channel: { id: 'D1' }, message: { ts: '17.1', text: 'git push?' }, actions: [{ value }] } });
/** The door opened on `r`, and paired by U1 sending the code it printed. */
const paired = async (r: ReturnType<typeof rig>): Promise<void> => {
  const door = await ensureSlack(r.deps);
  await settle();
  r.hear(dm('e1', 'U1', door?.code ?? ''));
  await settle();
};

describe('the Slack door', () => {
  it('stays shut, and asks Slack nothing, while a token or the folder is missing', async () => {
    for (const r of [rig({ tokens: false, folder: '/r' }), rig({ tokens: true, folder: '' })]) {
      expect(await ensureSlack(r.deps)).toBeNull();
      expect(r.api).toEqual([]);
    }
  });

  it('pairs the one person who sends its code, and only they drive it: a line is a turn, a card has buttons, a press is an answer', async () => {
    const r = rig({ tokens: true, folder: '/r' });
    const door = await ensureSlack(r.deps);
    await settle();
    expect(r.api.map((a) => a.method)).toEqual(['apps.connections.open']);
    r.hear(dm('e1', 'U2', 'hello'));
    r.hear(dm('e2', 'U1', door?.code ?? ''));
    await settle();
    expect(r.slack.now).toEqual({ folder: '/r', user: 'U1', channel: 'D1' });
    r.hear(dm('e3', 'U2', door?.code ?? ''));
    r.hear(dm('e4', 'U1', 'what is running'));
    await settle();
    expect(r.calls.filter((c) => c.method !== 'repo.attach')).toEqual([{ method: 'turn.run', params: { input: 'what is running', door: 'remote', via: 'slack' } }]);
    r.bus.emit({ type: 'question.asked', questionId: 'q3', text: 'git push?', options: ['allow', 'deny'], taskId: '7', kind: 'permission' });
    await settle();
    r.hear(press('e5', 'U2', 'q3|allow'));
    r.hear(press('e6', 'U1', 'q3|deny'));
    await settle();
    expect(r.calls.at(-1)).toEqual({ method: 'question.answer', params: { questionId: 'q3', answer: 'deny', door: 'remote', via: 'slack' } });
    expect(r.acks.map((a): unknown => JSON.parse(a))).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map((id) => ({ envelope_id: id })));
    const posted = r.api.filter((a) => a.method === 'chat.postMessage');
    expect(posted.map((p) => p.body['channel'])).toEqual(['D1', 'D1']);
    expect(posted.map((p) => p.body['text'])).toEqual(['Paired — what you send here goes to Briefy, and its cards come here to be answered.', 'git push?']);
    expect(r.api.filter((a) => a.method === 'chat.update').map((a) => a.body['text'])).toEqual(['git push?\n→ deny']);
    closeSlack();
  });

  it('answers a message with a file on it with why it was not sent on, and only to the person paired', async () => {
    const r = rig({ tokens: true, folder: '/r' });
    await paired(r);
    const shared = (id: string, user: string): unknown => ({ type: 'events_api', envelope_id: id, payload: { event: { type: 'message', subtype: 'file_share', channel_type: 'im', channel: 'D1', user, text: 'why is this red?', files: [{ id: 'F1' }] } } });
    r.hear(shared('e2', 'U2'));
    r.hear(shared('e3', 'U1'));
    await settle();
    expect(r.calls.filter((c) => c.method === 'turn.run')).toEqual([]);
    expect(r.api.filter((a) => a.method === 'chat.postMessage').slice(1).map((a) => a.body['text'])).toEqual([expect.stringContaining('cannot read files from Slack')]);
    expect(r.acks).toHaveLength(3);
    closeSlack();
  });

  // Row 41: a press on a card that had closed read `allow — no such question` here. The card says the daemon's own
  // sentence now — the card is closed, and why — the one every door says (`harness/ask.ts closedLine`).
  it('says on the card, in the daemon’s own words, why a press was not taken', async () => {
    const closed = '#7\'s card is closed — it was already answered';
    const r = rig({ tokens: true, folder: '/r', refuse: closed });
    await paired(r);
    r.hear(press('e2', 'U1', 'q3|allow'));
    await settle();
    expect(r.api.filter((a) => a.method === 'chat.update').map((a) => a.body['text'])).toEqual([`git push?\n→ ${closed}`]);
    closeSlack();
  });

  // Row 41: a card answered in words, and a password, came here with y and n buttons — a tap answered either "y".
  it('posts a card with nothing to press — words, or a secret — with no buttons, saying where it is answered', async () => {
    const r = rig({ tokens: true, folder: '/r' });
    await paired(r);
    r.hear(dm('e2', 'U1', 'add a database'));
    await settle();
    r.bus.emit({ type: 'question.asked', questionId: 'q4', text: 'which database?', options: [], taskId: '7', kind: 'question' });
    r.bus.emit({ type: 'question.asked', questionId: 'q5', text: 'Slack bot token', options: [], kind: 'question', secret: true });
    await settle();
    const cards = r.api.filter((a) => a.method === 'chat.postMessage').slice(1);
    expect(cards.map((c) => c.body['text'])).toEqual(['which database?\nanswer it in Briefy, in words — a message here is not its answer', 'Slack bot token\na secret: answer it in Briefy, where it shows as dots — never type it here']);
    expect(cards.map((c) => (Array.isArray(c.body['blocks']) ? c.body['blocks'].length : 0))).toEqual([1, 1]);
    closeSlack();
  });
});

describe('/slack', () => {
  const said = (r: ReturnType<typeof rig>, answers: readonly string[]): Parameters<typeof slackSaid>[1] => {
    const asked = [...answers];
    return { store: r.store, ask: () => Promise.resolve(asked.shift() ?? ''), folder: '/r', door: r.deps, ...(r.deps.dial === undefined ? {} : { dial: r.deps.dial }) };
  };

  it('keeps nothing that is not a Slack token, and asks Slack nothing about it', async () => {
    const r = rig({ tokens: false, folder: '' });
    expect(await slackSaid(['connect'], said(r, ['sk-not-slack']))).toBe('slack: nothing kept — a bot token starts with xoxb-');
    expect(await slackSaid(['connect'], said(r, ['xoxb-bot', 'xoxb-again']))).toBe('slack: nothing kept — an app token starts with xapp-');
    expect(r.api).toEqual([]);
    expect(r.deps.store.doorOf(SLACK_BOT)).toBeNull();
  });

  it('checks both tokens with Slack, keeps them sealed, opens the door on this folder, and says the code; off forgets both', async () => {
    const r = rig({ tokens: false, folder: '' });
    const connected = await slackSaid(['connect'], said(r, ['xoxb-bot', 'xapp-app']));
    expect(connected).toMatch(/^slack: connected to your workspace — send the app this code in a direct message to pair it: [0-9a-f]{8}\./u);
    expect(r.api.map((a) => a.method).slice(0, 2)).toEqual(['auth.test', 'apps.connections.open']);
    expect([r.deps.store.doorOf(SLACK_BOT), r.deps.store.doorOf(SLACK_APP), r.slack.now.folder]).toEqual(['xoxb-bot', 'xapp-app', '/r']);
    expect(await slackSaid([], said(r, []))).toMatch(/^slack: connected, not paired — send the app this code in a direct message: [0-9a-f]{8}$/u);
    expect(await slackSaid(['off'], said(r, []))).toBe('slack: off — both tokens forgotten, the door closed');
    expect([r.deps.store.doorOf(SLACK_BOT), r.slack.now]).toEqual([null, { folder: '', user: '', channel: '' }]);
  });
});
