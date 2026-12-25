// The settings dialog's connections tab (split from `settings-rows.ts` at the 300-line rule): the browser web work
// uses, the work tools that bring tasks in or take Briefy elsewhere, and the sites Briefy signs in to.
import { connected, flag, kept, ON_OFF, typed, type ChoiceRow, type GoRow, type Tab, WAITING } from './settings-model.js';
import { logins } from './settings-logins.js';

const extension: GoRow = {
  kind: 'go',
  id: 'extension',
  name: 'Browser extension',
  help: 'Work uses your own browser, signed in as you, via the Briefy extension.',
  applies: (s) => (s.browser?.state === 'connected' ? 'Paired: web work uses it first' : 'Not paired: work uses your open Chrome, else Briefy’s own window'),
  shown: (s) => (s.browser === null ? WAITING : s.browser.state === 'connected' ? { text: '● connected', tone: 'good', detail: `${String(s.browser.tabs)} tabs` } : { text: `○ ${s.browser.state}`, tone: 'quiet' }),
  verb: (s) => (s.browser?.state === 'connected' ? 'show' : 'pair'),
  go: (s) => typed(s.browser?.state === 'connected' ? '/browser' : '/browser pair'),
  more: (s) => (s.browser?.state === 'connected' ? '↵ shows which browser web work uses' : '↵ shows the one step that pairs it'),
};

/** `/browser always <door>`, and `off` for "the first that answers" — the command's own words (`clients/browser-said.ts`). */
const DOOR_WORD: Readonly<Record<string, string>> = { auto: 'off', extension: 'extension', 'your chrome': 'door', 'own window': 'own' };
const DOOR_SHOWN: Readonly<Record<string, string>> = { '': 'auto', extension: 'extension', door: 'your chrome', own: 'own window' };
const DOOR_MEANS: Readonly<Record<string, string>> = { auto: 'automatic: the extension, else your open Chrome, else Briefy’s own', extension: 'extension: always your browser, through the Briefy extension', 'your chrome': 'your chrome: your Chrome, through its debug port', 'own window': 'own window: a Chrome of Briefy’s own, signed in to nothing of yours' };
const door: ChoiceRow = {
  kind: 'choice',
  id: 'door',
  name: 'Browser to use',
  standard: 'auto',
  help: 'Which browser web work uses.',
  applies: 'applies to the next web action',
  choices: Object.keys(DOOR_MEANS).map((w) => ({ word: w, label: w === 'auto' ? 'automatic' : w })),
  current: (s) => (s.view === null ? '' : (DOOR_SHOWN[s.view.browser] ?? 'auto')),
  choose: (word) => kept(`/browser always ${DOOR_WORD[word] ?? 'off'}`),
  means: (word) => DOOR_MEANS[word] ?? word,
};

const eye: ChoiceRow = {
  kind: 'choice',
  id: 'eye',
  name: 'Local vision model',
  standard: 'off',
  help: 'A local model reads page buttons with no label, not your chat model.',
  applies: 'starts at a task’s first look at a page',
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.eye),
  choose: (word) => kept(`/eye ${word}`),
  means: (word) => (word === 'on' ? 'on: a 1.2 GB download, asked first · about 1.2 s per look' : 'off: your chat model reads the page · off deletes the download'),
};

const linear: GoRow = {
  kind: 'go',
  id: 'linear',
  name: 'Linear',
  help: 'Linear issues labelled “briefy” become tasks, checked every 2 minutes.',
  applies: (s) => (s.view?.linear.connected !== true ? '' : s.view.linear.team === '' ? 'No team for this project: no issues are picked up' : 'Pull requests say Fixes <issue>'),
  shown: (s) => (s.view === null ? WAITING : !s.view.linear.connected ? { text: '○ not connected', tone: 'quiet' } : s.view.linear.team === '' ? { text: '● connected · no team', tone: 'bad' } : { text: '● connected', tone: 'good', detail: `team ${s.view.linear.team}` }),
  verb: (s) => (s.view?.linear.connected === true ? 'show' : 'connect'),
  go: () => typed('/linear'),
  more: () => '↵ connects, picks this project’s team, or disconnects',
};

const slack: GoRow = {
  kind: 'go',
  id: 'slack',
  name: 'Slack',
  help: 'Talk to Briefy in a Slack direct message, through its own Slack app.',
  applies: 'Messages run in the project Slack was connected from',
  shown: (s) => (s.view === null ? WAITING : connected({ on: s.view.slack.connected }, { on: s.view.slack.paired ? 'paired' : 'connected', off: 'not connected' })),
  verb: (s) => (s.view?.slack.connected === true ? 'show' : 'connect'),
  go: () => typed('/slack'),
  more: () => '↵ connects and pairs · tokens are typed into masked fields',
};

const phone: GoRow = {
  kind: 'go',
  id: 'phone',
  name: 'Phone',
  help: 'Approve and merge from your phone, through Briefy’s relay.',
  applies: (s) => {
    if (s.view?.off.includes('phone') === true) return '/settings phone on turns it back on';
    return s.view?.relay === true ? 'briefy pair --new in a shell cuts off a phone you lost' : 'Set up with briefy pair in a shell';
  },
  shown: (s) => {
    if (s.phone) return { text: '● a phone is connected', tone: 'good' };
    if (s.relay) return { text: '● answering', tone: 'good' };
    if (s.view?.off.includes('phone') === true) return { text: '○ off', tone: 'quiet' };
    return s.view?.relay === true ? { text: '○ set up, not answering', tone: 'bad' } : { text: '○ not set up', tone: 'quiet' };
  },
  verb: () => 'show',
  go: () => typed('/relay'),
  more: () => '↵ shows the link your phone opens',
};

const context: GoRow = {
  kind: 'go',
  id: 'context',
  name: 'Code search',
  help: 'Tool servers (MCP) that workers use to search your code.',
  applies: 'applies to the next task',
  shown: (s) => (s.view === null ? WAITING : s.view.context.length === 0 ? { text: 'none', tone: 'quiet' } : { text: s.view.context.join(', '), tone: 'plain' }),
  verb: () => 'show',
  go: () => typed('/context'),
  more: () => '↵ shows them, and adds or removes one',
};

export const connections: Tab = {
  name: 'Connections',
  groups: [
    { head: () => 'Browser · all projects', rows: [extension, door, eye] },
    { head: () => 'Work tools · all projects', rows: [linear, slack, phone, context] },
    { head: () => 'Sign-ins · all projects', rows: [logins] },
  ],
};

