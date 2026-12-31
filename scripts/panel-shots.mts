// Pictures of the built side panel in each of its states, at two widths in both themes, for a person to look at:
//   BRIEFY_HOME=$(mktemp -d) bun scripts/panel-shots.mts <folder>
// It starts a real Chrome with the extension in it, paired with a daemon's front door whose client is a script
// (`src/evals/panel-stand.ts`). It exits 1 where a state never came up or the page scrolls sideways.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Job } from '../src/core/job.js';
import { BY_ID, fullList, LONG_NAMED, scriptedClient, TWINS, type ScriptedClient } from '../src/clients/panel-fixture.js';
import { ok } from '../src/core/result.js';
import { boardRow } from '../src/evals/board-fixture.js';
import { onStand } from '../src/evals/browser-stand.js';
import { EMPTY_CATALOG, setCatalog } from '../src/providers/catalog.js';
import { held } from '../src/evals/kit.js';
import { openPanel, SIDEWAYS, type OpenPanel, type PanelView } from '../src/evals/panel-stand.js';

const WIDTHS = [480, 400, 320];
const THEMES = ['dark', 'light'] as const;
const stamp = { seq: 1, at: 0, repo: '' };

const REPLY = `## What changed
The upload route now **limits each account** to *ten* files a minute. ~~Twenty~~ was too many.
A second line of the same paragraph, with \`src/upload.ts\` in it.

- Reads the account from the session
- Answers \`429\` with a \`Retry-After\`
  - and says so in the log

1. Run the check
2. Open the [pull request](https://github.com/example/app/pull/42)

> The limit is per account, not per address.

\`\`\`ts
export const limit = perMinute({ files: 10, by: (request) => request.session.account, answer: 429 });
\`\`\`

| Route | Limit |
|---|---|
| /upload | 10 a minute |
| /avatar | none |

---

A page's own words stay words: <img src=x onerror=alert(1)> and [this](javascript:alert(1)).`;

type Scene = { readonly page?: PanelView['page']; readonly door?: PanelView['door']; /** What the daemon says once the panel is up. */ readonly say?: (c: ScriptedClient) => void; /** Holds once the state is drawn. */ readonly until: string; readonly after?: (p: OpenPanel) => Promise<unknown>; /** What the scene proves, checked once it is drawn. */ readonly proves?: (p: OpenPanel) => Promise<boolean> };

const said = (c: ScriptedClient, turnId: string, input: string, reply: string): void => {
  c.emit({ type: 'turn.started', turnId, kind: 'chat', input, ...stamp });
  c.emit({ type: 'turn.delta', turnId, text: reply, ...stamp });
  c.emit({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, ...stamp });
};
const asking = (c: ScriptedClient): void => {
  said(c, 't1', 'Tell #launch the release is out', 'The message is written. It goes out once you allow it.');
  c.emit({ type: 'question.asked', questionId: 'q1', text: 'Send this message in Slack?\nTo #launch, from your account', options: ['Allow', 'Deny'], ...stamp });
};

/** A turn at work: two calls back, one that failed, and a long one under way. */
const stepping = (c: ScriptedClient): void => {
  const call = (callId: string, name: string, input: unknown): void => { c.emit({ type: 'tool.called', turnId: 't1', callId, name, input, ...stamp }); };
  const back = (callId: string, name: string, output: unknown): void => { c.emit({ type: 'tool.result', turnId: 't1', callId, name, output, ms: 1, ...stamp }); };
  c.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'Is the upload limit live on the site?', ...stamp });
  c.emit({ type: 'turn.delta', turnId: 't1', text: 'I check the code, then the site.', ...stamp });
  call('c1', 'read_file', { path: 'src/upload.ts' });
  back('c1', 'read_file', 'ok');
  call('c2', 'shell', { command: 'npm test' });
  back('c2', 'shell', { error: 'exit 1' });
  call('c3', 'browser', { task: 'upload eleven files' });
  c.emit({ type: 'tool.progress', turnId: 't1', callId: 'c3', text: 'open /upload', ...stamp });
};
/** A browser goal of a turn, as the daemon tells it. */
const JOB_STEPS: Job['steps'] = [['Opened', 'Booking.example: hotels and more'], ['Typed', '"Lisbon"'], ['Pressed', 'Search'], ['Ticked', 'Breakfast included'], ['Ticked', 'Very good: 8+'], ['Chose', 'Price (lowest first)']].map(([did = '', what = ''], i) => ({ id: String(i), state: 'done', did, what }));
const LONG_NAME = 'Show the 1,204 places with breakfast included and free cancellation until the day before arrival, sorted by distance from the old town';
const jobTold = (c: ScriptedClient, over: Partial<Job>): void => {
  c.emit({ type: 'tool.progress', turnId: 'j1', callId: 'j', text: 'reading the page', job: { site: 'booking.example', sites: ['booking.example'], ms: 24_000, steps: JOB_STEPS, ...over }, ...stamp });
};
const working = (over: Partial<Job>, ask = 'Find the cheapest hotel in Lisbon from 3 to 6 March for two, score 8 or more, with breakfast') => (c: ScriptedClient): void => {
  c.emit({ type: 'turn.started', turnId: 'j1', kind: 'chat', input: ask, ...stamp });
  c.emit({ type: 'tool.called', turnId: 'j1', callId: 'j', name: 'browser', input: { do: ask }, ...stamp });
  jobTold(c, over);
};
const JOB_UP = `document.querySelector('.job') !== null`;
const answeredBy = (over: Partial<Job>, reply: string) => (c: ScriptedClient): void => {
  working({ ms: 43_000, end: 'done', ...over })(c);
  c.emit({ type: 'tool.result', turnId: 'j1', callId: 'j', name: 'browser', output: 'ok', ms: 1, ...stamp });
  c.emit({ type: 'turn.delta', turnId: 'j1', text: reply, ...stamp });
  c.emit({ type: 'turn.done', turnId: 'j1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, ...stamp });
};
const HOTEL = 'The cheapest is **Hotel Example**.\n\n- **Score:** 8.2, very good\n- **Total:** €228, breakfast included\n\nThe next one costs €267. I booked nothing.';
const MODELS_UP = `document.querySelector('#model').checkVisibility()`;
const STEPS_UP = `document.querySelectorAll('.steps.running .step').length === 3`;

const MOST = ['low', 'medium', 'high'], ALL = [...MOST, 'xhigh', 'max'];
/** The model and the project's effort a scene stands on. */
const SONNET = 'acme:sonnet-5-6', LOCAL = 'ollama:qwen3:8b', LONG = 'acp:cursor:a-model-with-a-very-long-name-that-goes-on';
const on = { front: SONNET, effort: 'high', ids: BY_ID, others: false };
/** Moved as the terminal's `/use` and `/effort` would, onto a model that takes `levels`; null where nobody has said. */
const standing = (front: string, effort: string, levels: readonly string[] | null = MOST) => (c: ScriptedClient): void => {
  Object.assign(on, { front, effort });
  const facts = { efforts: [...(levels ?? [])], fast: false };
  setCatalog({ ...EMPTY_CATALOG, ...(levels === null ? {} : { facts: { 'sonnet-5-6': facts, 'opus-5-6': facts, 'qwen3:8b': facts } }) });
  c.emit({ type: 'settings.changed', what: '/effort', ...stamp });
};
const listOpen = (p: { readonly press: (selector: string) => Promise<void> }): Promise<void> => p.press('#model');
const agentShown = (id: string) => async (p: Parameters<typeof listOpen>[0]): Promise<void> => { await listOpen(p); await p.press(`[data-agent="${id}"]`); };
/** The same model on another list. */
const listing = (o: Partial<typeof on>) => (c: ScriptedClient): void => { Object.assign(on, o); standing(SONNET, 'high', ALL)(c); };
const SIX = `document.querySelectorAll('#models [data-word]').length === 6`;
const saidIs = (part: string): string => `document.querySelector('#effort-said')?.textContent.includes(${JSON.stringify(part)}) === true`;

type Page = { readonly read: (expression: string) => Promise<unknown>; readonly until: (expression: string) => Promise<void> };
/** A line sent whose turn has not begun. */
const sentLine = async (p: Page): Promise<void> => {
  await p.read(`(() => { const field = document.querySelector('#input'); field.value = 'joo'; field.dispatchEvent(new Event('input')); document.querySelector('#send').click(); })()`);
  await p.until(`document.querySelector('.step .clock') !== null`);
};
const firstUse = (): void => { daemon.emit({ type: 'question.asked', questionId: 'q9', text: 'Use Cursor in proj?\nCursor can then run code and change files here, by this project’s own settings.', options: ['Use Cursor', 'Not now'], ...stamp }); };
/** The button as it stands where the tab is one of Briefy's; no tab here is. */
const showsTab = async (p: Page): Promise<void> => { await p.read(`document.querySelector('.show').hidden = false`); };

/** Files as the page is given them: pictures drawn in the page as a page's screenshot would look, `hue` telling them
 *  apart, or any other file by its kind. */
const FILES = `const pic = (name, hue) => new Promise((ok) => { const c = document.createElement('canvas'); c.width = 320; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#f4f4f5'; g.fillRect(0, 0, 320, 200); g.fillStyle = 'hsl(' + hue + ' 60% 45%)'; g.fillRect(0, 0, 320, 36); g.fillStyle = '#d4d4d8'; for (let i = 0; i < 5; i++) g.fillRect(20, 56 + i * 26, 200 + (i % 2) * 60, 12); g.strokeStyle = '#dc2626'; g.lineWidth = 4; g.strokeRect(220, 120, 80, 50); c.toBlob((b) => ok(new File([b], name, { type: 'image/png' })), 'image/png'); }); const other = (name, type, size) => new File([new Uint8Array(size)], name, { type });`;
const pics = (...names: readonly string[]): string => names.map((n, i) => `pic(${JSON.stringify(n)}, ${String(210 + i * 70)})`).join(', ');
/** Files pasted on the field or dropped on the conversation, as the browser hands them to the page; then the field's words. */
const offering = (how: 'paste' | 'drop', files: string, words = '') => async (p: Page): Promise<void> => {
  await p.read(`(async () => { ${FILES} const dt = new DataTransfer(); for (const f of await Promise.all([${files}])) dt.items.add(f);
    const input = document.querySelector('#input'); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input'));
    if (${JSON.stringify(how)} === 'paste') input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    else document.querySelector('#lines').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  await p.until(`document.querySelector('#held').hidden === false || document.querySelector('#refused').hidden === false`);
};
const holds = (p: Page, names: readonly string[], refused: string | null): Promise<boolean> => p.read(`JSON.stringify([...document.querySelectorAll('#held .picture')].map((d) => [d.querySelector('img').alt, d.querySelector('button').ariaLabel])) === ${JSON.stringify(JSON.stringify(names.map((n) => [n, `Remove ${n}`])))} && document.querySelector('#refused').hidden === ${String(refused === null)} && document.querySelector('#refused').textContent === ${JSON.stringify(refused ?? '')}`).then((v) => v === true);
/** Sent: the line draws its pictures over its words, nothing waits above the field, and the daemon was given them. */
const sentWith = (n: number, words: string) => async (p: Page): Promise<boolean> => {
  const run = daemon.calls.findLast((c) => c.method === 'turn.run')?.params as { input?: string; images?: readonly { mediaType: string }[] } | undefined;
  const drawn = await p.read(`document.querySelectorAll('.line.you .pictures img').length === ${String(n)} && document.querySelector('.line.you').textContent === ${JSON.stringify(words)} && document.querySelector('#held').hidden`);
  return drawn === true && run?.input === words && run.images?.length === n && run.images.every((i) => i.mediaType === 'image/png');
};
const send = async (p: OpenPanel): Promise<void> => {
  await p.press('#send');
  await p.until(`document.querySelector('.line.you') !== null`);
};
const KIND = 'report.pdf was not added: only PNG and JPEG pictures can be added here. Drop other files on the chat in the terminal.';
const FIFTH = 'One picture was not added: a line carries at most 4 pictures.';
const LARGE = 'huge.png was not added: one line\'s pictures together can be at most 11 MB.';
const READY = `document.querySelector('#send') !== null`;
const OLDER = 'screenshot.png was not added: this Briefy does not take pictures from the side panel yet. Updating Briefy does.';
const PICTURE_SCENES: Readonly<Record<string, Scene>> = {
  'pictures-one': { until: READY, after: offering('drop', pics('screenshot.png'), 'What is wrong on this page?'), proves: (p) => holds(p, ['screenshot.png'], null) },
  'pictures-four': { until: READY, after: offering('drop', pics('home.png', 'cart.png', 'pay.png', 'done.png'), 'Do these four match the design?'), proves: (p) => holds(p, ['home.png', 'cart.png', 'pay.png', 'done.png'], null) },
  'pictures-pasted': { until: READY, after: async (p) => { await offering('paste', pics('image.png'))(p); await offering('paste', pics('image.png'))(p); }, proves: (p) => holds(p, ['pasted picture', 'pasted picture 2'], null) },
  'pictures-refused-kind': { until: READY, after: offering('drop', `other('report.pdf', 'application/pdf', 10), ${pics('screenshot.png')}`, 'What is wrong on this page?'), proves: (p) => holds(p, ['screenshot.png'], KIND) },
  'pictures-refused-fifth': { until: READY, after: offering('drop', pics('1.png', '2.png', '3.png', '4.png', '5.png'), 'Do these match the design?'), proves: (p) => holds(p, ['1.png', '2.png', '3.png', '4.png'], FIFTH) },
  'pictures-too-large': { until: READY, after: offering('drop', `other('huge.png', 'image/png', 12 * 1048576)`, 'What is wrong on this page?'), proves: (p) => holds(p, [], LARGE) },
  'pictures-older-daemon': { door: 'older', until: `document.querySelectorAll('#rows .row').length === 3`, after: offering('drop', pics('screenshot.png'), 'What is wrong on this page?'), proves: (p) => holds(p, [], OLDER) },
  'pictures-removed': {
    until: READY,
    after: async (p) => { await offering('drop', pics('before.png', 'after.png'), 'Which is right?')(p); await p.press('#held .picture button'); await p.arrow('Down'); },
    proves: async (p) => (await holds(p, ['after.png'], null)) && (await p.read(`document.querySelector('#heard').textContent === 'Removed before.png' && document.activeElement?.ariaLabel === 'Remove after.png'`)) === true,
  },
  'pictures-sent': { say: standing('acp:cursor', 'high'), until: `document.querySelector('#model-name').textContent.startsWith('Cursor')`, after: async (p) => { await offering('drop', pics('screenshot.png'), 'What is wrong on this page?')(p); await send(p); }, proves: sentWith(1, 'What is wrong on this page?') },
  'pictures-sent-alone': { say: standing('acp:cursor', 'high'), until: `document.querySelector('#model-name').textContent.startsWith('Cursor')`, after: async (p) => { await offering('drop', pics('screenshot.png'))(p); await send(p); }, proves: sentWith(1, 'screenshot.png') },
};

const SCENES: Readonly<Record<string, Scene>> = {
  ...PICTURE_SCENES,
  'first-open': { until: `document.querySelector('#welcome').checkVisibility()` },
  card: { say: asking, until: `document.querySelectorAll('.answers button').length === 2` },
  several: { say: (c) => { c.emit({ type: 'question.asked', questionId: 'q2', text: 'Which checks should run?', options: ['Lint', 'Types', 'Unit tests'], several: true, ...stamp }); }, until: `document.querySelectorAll('.answers button').length === 4`, after: (p) => p.read(`document.querySelector('.answers button').click()`) },
  answered: { say: (c) => { asking(c); c.emit({ type: 'question.answered', questionId: 'q1', answer: 'Allow', ...stamp }); }, until: `document.querySelector('.took') !== null` },
  folded: { say: asking, until: `document.querySelectorAll('#rows .row').length > 0 && document.querySelector('.answers') !== null`, after: (p) => p.read(`document.querySelector('#board summary').click()`) },
  reply: { say: (c) => { said(c, 't1', 'What did you change?', REPLY); }, until: `document.querySelector('.line.briefy hr') !== null`, after: (p) => p.read(`document.querySelector('#lines').scrollTop = 0`) },
  'reply-end': { say: (c) => { said(c, 't1', 'What did you change?', REPLY); }, until: `document.querySelector('.line.briefy hr') !== null`, after: (p) => p.read(`document.querySelector('#lines').scrollTop = 1e6`) },
  streaming: { say: (c) => { c.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'And now?', ...stamp }); c.emit({ type: 'turn.delta', turnId: 't1', text: 'Now I am **reading the', ...stamp }); }, until: `document.querySelector('.line.open strong') !== null` },
  steps: { say: stepping, until: `${STEPS_UP} && document.querySelector('#stop').checkVisibility()` },
  'steps-and-words': { say: stepping, until: STEPS_UP, after: (p) => p.read(`(() => { const field = document.querySelector('#input'); field.value = 'And the avatar route?'; field.dispatchEvent(new Event('input')); })()`) },
  stopping: { say: stepping, until: STEPS_UP, after: (p) => p.read(`document.querySelector('#stop').click()`) },
  'steps-folded': { say: (c) => { stepping(c); c.emit({ type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it', stopped: true, ...stamp }); }, until: `document.querySelector('.steps:not(.running) summary')?.checkVisibility() === true` },
  'steps-opened': { say: (c) => { stepping(c); c.emit({ type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it', stopped: true, ...stamp }); }, until: `document.querySelector('.steps:not(.running) summary')?.checkVisibility() === true`, after: (p) => p.read(`document.querySelector('.steps summary').click()`) },
  sent: { say: standing('acp:cursor', 'high'), until: `document.querySelector('#model-name').textContent.startsWith('Cursor')`, after: (p) => sentLine(p) },
  'sent-asked': { say: standing('acp:cursor', 'high'), until: `document.querySelector('#model-name').textContent.startsWith('Cursor')`, after: async (p) => { await sentLine(p); firstUse(); await p.until(`document.querySelector('.answers') !== null`); } },
  'sent-answered': { say: standing('acp:cursor', 'high'), until: `document.querySelector('#model-name').textContent.startsWith('Cursor')`, after: async (p) => { await sentLine(p); firstUse(); daemon.emit({ type: 'question.answered', questionId: 'q9', answer: 'Use Cursor', ...stamp }); await p.until(`document.querySelector('.took') !== null`); } },
  'goal-tab': { say: working({ site: 'a-very-long-name-of-a-booking-site-for-hotels.example', now: { text: 'Reading the page' } }), until: JOB_UP, after: showsTab },
  begun: { say: (c) => { c.emit({ type: 'turn.started', turnId: 'j1', kind: 'chat', input: 'And now?', ...stamp }); }, until: `document.querySelector('.course [data-state="running"]') !== null` },
  goal: { say: working({ now: { text: 'Reading the page' } }), until: JOB_UP },
  'goal-batch': { say: working({ steps: [...JOB_STEPS, { id: 'a', state: 'running', did: 'Pressing', what: 'Sort' }, { id: 'b', state: 'running', did: 'Pressing', what: 'Show results' }] }), until: JOB_UP },
  'goal-forty': { say: working({ steps: Array.from({ length: 40 }, (_, i) => ({ id: String(i), state: 'done' as const, did: 'Pressed', what: `Next page ${String(i + 1)}` })), earlier: 160, now: { text: 'Deciding what to do next' } }), until: JOB_UP, after: (p) => p.read(`document.querySelector('.job .earlier').click()`) },
  'goal-long': { say: working({ site: 'a-very-long-name-of-a-booking-site-for-hotels.example', steps: [...JOB_STEPS, { id: 'l', state: 'done', did: 'Pressed', what: LONG_NAME }, { id: 'm', state: 'failed', did: 'Could not press', what: LONG_NAME, note: 'Something else was in front of it' }], now: { text: 'Deciding what to do next' } }), until: JOB_UP },
  'goal-waits': { say: (c) => { working({ steps: [...JOB_STEPS, { id: 'f', state: 'failed', did: 'Could not press', what: 'Sort', note: 'Something else was in front of it' }, { id: 'u', state: 'unknown', did: 'Pressed', what: 'Continue', note: 'It may have been sent, and its result is not known' }], now: { text: 'Waiting for you', user: true } })(c); c.emit({ type: 'question.asked', questionId: 'q1', text: 'The site asks for a code sent to your phone', options: ['Continue', 'Stop here'], ...stamp }); }, until: `${JOB_UP} && document.querySelector('.answers') !== null` },
  'goal-done': { say: answeredBy({}, HOTEL), until: `document.querySelector('.line.briefy ul') !== null` },
  'goal-opened': { say: answeredBy({ sites: ['booking.example', 'maps.example'] }, HOTEL), until: `document.querySelector('.line.briefy ul') !== null`, after: (p) => p.read(`document.querySelector('.job summary').click()`) },
  'goal-failed': { say: answeredBy({ end: 'not done', sites: ['booking.example', 'maps.example', 'pay.example'] }, 'The site did not open its results.'), until: `document.querySelector('.line.briefy p') !== null` },
  'goal-stopped': { say: (c) => { working({})(c); c.emit({ type: 'turn.error', turnId: 'j1', message: 'stopped — you interrupted it', stopped: true, ...stamp }); jobTold(c, { ms: 31_000, end: 'stopped' }); }, until: `document.querySelector('.job summary') !== null` },
  models: { say: standing(SONNET, 'high', ALL), until: `${SIX} && document.querySelector('#model-effort').textContent === 'High'`, after: listOpen },
  'models-cursor': { say: standing(SONNET, 'high', ALL), until: SIX, after: agentShown('acp:cursor') },
  'models-cursor-on': { say: standing('acp:cursor:grok-4.7[context=256k,reasoning_effort=medium,fast=false]', 'own'), until: `document.querySelector('#model-name').textContent === 'grok-4.7'`, after: listOpen },
  'models-twins': { say: listing({ ids: TWINS }), until: SIX, after: agentShown('acp:cursor') },
  'models-long': { say: listing({ ids: LONG_NAMED }), until: SIX, after: agentShown('acp:cursor') },
  'models-local': { say: standing(SONNET, 'high', ALL), until: SIX, after: agentShown('local') },
  'models-more': { say: standing(SONNET, 'high', ALL), until: SIX, after: async (p) => { await listOpen(p); await p.press('#models .more'); } },
  'models-signed-out': { say: listing({ others: true }), until: `document.querySelector('[data-agent="acp:copilot"]') !== null`, after: agentShown('acp:copilot') },
  'models-key': { say: listing({ others: true }), until: `document.querySelector('[data-agent="api"]') !== null`, after: agentShown('api') },
  'models-codex-untold': { say: standing('codex-native-thread:cli', 'high'), until: `document.querySelector('#model-name').textContent === 'Codex'`, after: listOpen },
  'models-codex': { say: standing('codex-native-thread:gpt-6-luna', 'high', null), until: `document.querySelector('#model-name').textContent === 'gpt-6-luna'`, after: listOpen },
  'models-next': { say: stepping, until: `${MODELS_UP} && ${STEPS_UP}`, after: async (p) => { await p.read(`document.querySelector('[data-id="acme:opus-5-6"]').click()`); await p.until(`document.querySelector('#next').textContent !== ''`); } },
  'effort-six': { say: standing('acme:opus-5-6', 'xhigh', ALL), until: `document.querySelector('#model-effort').textContent === 'Xhigh'`, after: listOpen },
  'effort-own': { say: standing(SONNET, 'own'), until: saidIs('None chosen'), after: listOpen },
  'effort-key': { say: standing(LOCAL, 'own'), until: saidIs('Briefy asks'), after: listOpen },
  'effort-lacks': { say: standing(SONNET, 'max'), until: saidIs('Max is chosen'), after: listOpen },
  'effort-none': { say: standing(LOCAL, 'high', []), until: saidIs('takes no effort'), after: listOpen },
  'effort-cli': { say: standing('acp:cursor:composer-2.5[fast=false]', 'max'), until: saidIs('This CLI decides'), after: listOpen },
  'effort-long-name': { say: (c) => { on.ids = LONG_NAMED; standing(LONG, 'xhigh')(c); }, until: `document.querySelector('#model-effort').textContent === 'Xhigh'` },
  'effort-next': { say: (c) => { stepping(c); standing(SONNET, 'high')(c); }, until: `${STEPS_UP} && document.querySelector('#model-effort').textContent === 'High'`, after: async (p) => { await p.read(`document.querySelector('[data-word="low"]').click()`); await p.until(`document.querySelector('#next').textContent !== ''`); } },
  'new-chat-asks': { say: stepping, until: `${STEPS_UP} && document.querySelector('#clear').checkVisibility()`, after: async (p) => { await p.press('#clear'); await p.until(`document.querySelector('#clear-ask').checkVisibility()`); } },
  connecting: { door: 'silent', until: `document.body.dataset.link === 'connecting'` },
  'not-connected': { door: 'closed', until: `document.body.dataset.link === 'away'` },
  'not-agreed': { door: 'unasked', until: `document.querySelector('#agree').checkVisibility()` },
  'page-first': { page: 'options', door: 'unasked', until: `document.querySelector('#agree').checkVisibility()` },
  'page-needs-briefy': { page: 'options', door: 'unpaired', until: `document.querySelector('#needs').checkVisibility()` },
  'not-paired': { door: 'unpaired', until: `document.body.dataset.link === 'unpaired'` },
};

const folder = process.argv[2];
if (folder === undefined) {
  console.error('usage: bun scripts/panel-shots.mts <folder>');
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const board = [boardRow(0, 'done'), boardRow(1, 'running'), { ...boardRow(2, 'done'), state: 'failed' }];
const daemon: ScriptedClient = scriptedClient({ 'board.list': board, status: { candidate: 'c', prefixHash: 'h', busy: true, pending: [] }, 'turn.cancel': true, get 'front.list'() { return fullList(on.front, on); }, get 'settings.get'() { return { effort: on.effort }; }, get 'settings.set'() { queueMicrotask(() => { standing(on.front, 'low')(daemon); }); return ''; }, /** Never answered: a choice stays the next one, and a line sent waits. */ 'front.select': Promise.withResolvers().promise, 'turn.run': Promise.withResolvers().promise });

const taken = async (chrome: Parameters<typeof openPanel>[0], name: string, view: PanelView): Promise<readonly (readonly [string, boolean])[]> => {
  const scene = SCENES[name];
  if (scene === undefined) throw new Error(`no scene ${name}`);
  Object.assign(on, { front: SONNET, effort: 'high', ids: BY_ID, others: false });
  const panel = await openPanel(chrome, { ...view, ...(scene.page === undefined ? {} : { page: scene.page }), ...(scene.door === undefined ? {} : { door: scene.door }) });
  if (scene.door === undefined) await panel.until(`document.querySelectorAll('#rows .row').length === ${String(board.length)}`);
  scene.say?.(daemon);
  await panel.until(scene.until);
  await scene.after?.(panel);
  const file = `${name}-${String(view.width)}-${view.theme ?? 'dark'}.png`;
  writeFileSync(join(out, file), await panel.png());
  const wide = await panel.read(SIDEWAYS), proved = await scene.proves?.(panel);
  await panel.close();
  return [[`${file} does not scroll sideways`, wide === 0], ...(proved === undefined ? [] : [[`${file} shows what ${name} proves`, proved] as const])];
};

const views = WIDTHS.flatMap((width) => THEMES.map((theme) => ({ width, theme })));
const groups = await onStand('panel-shots', () => Promise.resolve({ close: () => Promise.resolve() }), (_s, chrome) =>
  Object.keys(SCENES).filter((name) => name.startsWith(process.env['SHOTS'] ?? '')).map((name) => [name, async () => {
    const checks: (readonly [string, boolean])[] = [];
    for (const view of views) checks.push(...(await taken(chrome, name, view)));
    return held(checks);
  }] as const), { front: () => Promise.resolve(ok(daemon.client)) });
console.log(`pictures → ${out}`);
process.exit(groups.every((g) => g.samples.every((s) => s.ok)) ? 0 : 1);
