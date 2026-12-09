// `/slack` (plan step 2c): the Slack door, connected, read back, and taken down. The app is made from its manifest in
// one link (`slack-door.ts`); its two tokens are asked on cards that echo dots, checked with Slack before either is
// kept, and kept sealed. The door then opens on this folder, and the one Slack user who sends the code it prints is
// the one who drives it.
import type { Asker } from '../harness/ask.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { MANIFEST_URL } from './slack-door.js';
import { closeSlack, ensureSlack, SLACK_APP, SLACK_BOT, slackCall, slackDoor, type Dial, type SlackDeps } from './slack.js';

const USAGE = '/slack connect · /slack off';
const ASK_BOT = `Paste your Slack bot token (xoxb-…)\nMake the app in one click at ${MANIFEST_URL}, install it, then copy its Bot User OAuth Token`;
const ASK_APP = 'Paste your Slack app token (xapp-…)\nIn the app: Basic Information → App-Level Tokens → Generate, with connections:write';
const NONE = { folder: '', user: '', channel: '' };

/** `door`: what the door itself is made of — the store, where its state is kept, its seat on the daemon, its log. */
export type SlackSaidDeps = { readonly store: Pick<SecretStore, 'doorOf' | 'keepDoor' | 'forgetDoor'>; readonly ask: Asker['ask']; readonly folder: string; readonly door: SlackDeps; readonly dial?: Dial };

/** The two tokens, asked and checked with Slack: the bot's names the workspace, the app's opens a socket. */
const tokens = async (d: SlackSaidDeps): Promise<{ readonly bot: string; readonly app: string; readonly team: string } | string> => {
  const bot = (await d.ask(ASK_BOT, [], { kind: 'question', secret: true })).trim();
  if (!bot.startsWith('xoxb-')) return 'slack: nothing kept — a bot token starts with xoxb-';
  const app = (await d.ask(ASK_APP, [], { kind: 'question', secret: true })).trim();
  if (!app.startsWith('xapp-')) return 'slack: nothing kept — an app token starts with xapp-';
  const dial = d.dial ?? fetch;
  const who = await slackCall(dial, bot, 'auth.test', {});
  if (!who.ok) return `slack: nothing kept — Slack refused the bot token: ${who.error}`;
  const socket = await slackCall(dial, app, 'apps.connections.open', {});
  if (!socket.ok) return `slack: nothing kept — Slack refused the app token: ${socket.error}`;
  return { bot, app, team: typeof who.value['team'] === 'string' ? who.value['team'] : 'your workspace' };
};

const connectSlack = async (d: SlackSaidDeps): Promise<string> => {
  const got = await tokens(d);
  if (typeof got === 'string') return got;
  for (const kept of [d.store.keepDoor(SLACK_BOT, got.bot, Date.now()), d.store.keepDoor(SLACK_APP, got.app, Date.now())]) {
    if (!kept.ok) return `slack: ${kept.error.message}`;
  }
  await d.door.slack.write({ ...NONE, folder: d.folder });
  const door = await ensureSlack(d.door);
  return door === null ? 'slack: the tokens are kept, but the door did not open' : `slack: connected to ${got.team} — send the app this code in a direct message to pair it: ${door.code}. Only that Slack user drives Briefy there, and what they send is typed here`;
};

const state = async (d: SlackSaidDeps): Promise<string> => {
  if (d.store.doorOf(SLACK_BOT) === null) return `slack: not connected — ${USAGE}`;
  const now = await d.door.slack.read();
  if (now.user !== '') return `slack: paired — what you send the app in a direct message is typed in ${now.folder}`;
  const door = slackDoor();
  return door === null ? 'slack: connected, but the door is closed — /slack connect opens it again' : `slack: connected, not paired — send the app this code in a direct message: ${door.code}`;
};

const off = async (d: SlackSaidDeps): Promise<string> => {
  closeSlack();
  const gone = [d.store.forgetDoor(SLACK_BOT), d.store.forgetDoor(SLACK_APP)].some((r) => r.ok && r.value);
  await d.door.slack.write(NONE);
  return gone ? 'slack: off — both tokens forgotten, the door closed' : 'slack: nothing was connected';
};

export const slackSaid = (rest: readonly string[], d: SlackSaidDeps): Promise<string> => {
  const [first = ''] = rest;
  if (first === '') return state(d);
  if (first === 'connect') return connectSlack(d);
  if (first === 'off') return off(d);
  return Promise.resolve(`slack: ${USAGE}`);
};
