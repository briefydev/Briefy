// Pictures of the built side panel in each of its states, at two widths in both themes, for a person to look at:
//   BRIEFY_HOME=$(mktemp -d) bun scripts/panel-shots.mts <folder>
// It starts a real Chrome with the extension in it, paired with a daemon's front door whose client is a script
// (`src/evals/panel-stand.ts`). It exits 1 where a state never came up or the page scrolls sideways.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fullList, scriptedClient, type ScriptedClient } from '../src/clients/panel-fixture.js';
import { ok } from '../src/core/result.js';
import { boardRow } from '../src/evals/board-fixture.js';
import { onStand } from '../src/evals/browser-stand.js';
import { EMPTY_CATALOG, setCatalog } from '../src/providers/catalog.js';
import { held } from '../src/evals/kit.js';
import { openPanel, SIDEWAYS, type OpenPanel, type PanelView } from '../src/evals/panel-stand.js';

const WIDTHS = [400, 320];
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

type Scene = { readonly page?: PanelView['page']; readonly door?: PanelView['door']; /** What the daemon says once the panel is up. */ readonly say?: (c: ScriptedClient) => void; /** Holds once the state is drawn. */ readonly until: string; readonly after?: (p: OpenPanel) => Promise<unknown> };

const said = (c: ScriptedClient, turnId: string, input: string, reply: string): void => {
  c.emit({ type: 'turn.started', turnId, kind: 'chat', input, ...stamp });
  c.emit({ type: 'turn.delta', turnId, text: reply, ...stamp });
  c.emit({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, ...stamp });
};
const working = (c: ScriptedClient): void => {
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
const MODELS_UP = `document.querySelector('#model').checkVisibility()`;
const STEPS_UP = `document.querySelectorAll('.steps.running .step').length === 3`;

const MOST = ['low', 'medium', 'high'], ALL = [...MOST, 'xhigh', 'max'];
/** The model and the project's effort a scene stands on. */
const SONNET = 'acme:sonnet-5-6', LOCAL = 'ollama:qwen3:8b', LONG = 'acp:cursor:a-model-with-a-very-long-name-that-goes-on';
const on = { front: SONNET, effort: 'high' };
/** Moved as the terminal's `/use` and `/effort` would, onto a model that takes `levels`; null where nobody has said. */
const standing = (front: string, effort: string, levels: readonly string[] | null = MOST) => (c: ScriptedClient): void => {
  Object.assign(on, { front, effort });
  const facts = { efforts: [...(levels ?? [])], fast: false };
  setCatalog({ ...EMPTY_CATALOG, ...(levels === null ? {} : { facts: { 'sonnet-5-6': facts, 'opus-5-6': facts, 'qwen3:8b': facts } }) });
  c.emit({ type: 'settings.changed', what: '/effort', ...stamp });
};
const listOpen = (p: { readonly read: (js: string) => Promise<unknown> }): Promise<unknown> => p.read(`document.querySelector('#model').click()`);
const SIX = `document.querySelectorAll('#models [data-word]').length === 6`;
const saidIs = (part: string): string => `document.querySelector('#effort-said')?.textContent.includes(${JSON.stringify(part)}) === true`;

const SCENES: Readonly<Record<string, Scene>> = {
  'first-open': { until: `document.querySelector('#welcome').checkVisibility()` },
  card: { say: working, until: `document.querySelectorAll('.answers button').length === 2` },
  several: { say: (c) => { c.emit({ type: 'question.asked', questionId: 'q2', text: 'Which checks should run?', options: ['Lint', 'Types', 'Unit tests'], several: true, ...stamp }); }, until: `document.querySelectorAll('.answers button').length === 4`, after: (p) => p.read(`document.querySelector('.answers button').click()`) },
  answered: { say: (c) => { working(c); c.emit({ type: 'question.answered', questionId: 'q1', answer: 'Allow', ...stamp }); }, until: `document.querySelector('.took') !== null` },
  folded: { say: working, until: `document.querySelectorAll('#rows .row').length > 0 && document.querySelector('.answers') !== null`, after: (p) => p.read(`document.querySelector('#board summary').click()`) },
  reply: { say: (c) => { said(c, 't1', 'What did you change?', REPLY); }, until: `document.querySelector('.line.briefy hr') !== null`, after: (p) => p.read(`document.querySelector('#lines').scrollTop = 0`) },
  'reply-end': { say: (c) => { said(c, 't1', 'What did you change?', REPLY); }, until: `document.querySelector('.line.briefy hr') !== null`, after: (p) => p.read(`document.querySelector('#lines').scrollTop = 1e6`) },
  streaming: { say: (c) => { c.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'And now?', ...stamp }); c.emit({ type: 'turn.delta', turnId: 't1', text: 'Now I am **reading the', ...stamp }); }, until: `document.querySelector('.line.open strong') !== null` },
  steps: { say: stepping, until: `${STEPS_UP} && document.querySelector('#stop').checkVisibility()` },
  'steps-and-words': { say: stepping, until: STEPS_UP, after: (p) => p.read(`(() => { const field = document.querySelector('#input'); field.value = 'And the avatar route?'; field.dispatchEvent(new Event('input')); })()`) },
  stopping: { say: stepping, until: STEPS_UP, after: (p) => p.read(`document.querySelector('#stop').click()`) },
  'steps-folded': { say: (c) => { stepping(c); c.emit({ type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it', stopped: true, ...stamp }); }, until: `document.querySelector('.steps:not(.running) summary')?.checkVisibility() === true` },
  'steps-opened': { say: (c) => { stepping(c); c.emit({ type: 'turn.error', turnId: 't1', message: 'stopped — you interrupted it', stopped: true, ...stamp }); }, until: `document.querySelector('.steps:not(.running) summary')?.checkVisibility() === true`, after: (p) => p.read(`document.querySelector('.steps summary').click()`) },
  models: { say: standing(SONNET, 'high', ALL), until: `${SIX} && document.querySelector('#model-effort').textContent === 'High'`, after: listOpen },
  'models-cursor': { say: standing(SONNET, 'high', ALL), until: SIX, after: async (p) => { await listOpen(p); await p.read(`document.querySelector('[data-agent="acp:cursor"]').click()`); } },
  'models-local': { say: standing(SONNET, 'high', ALL), until: SIX, after: async (p) => { await listOpen(p); await p.read(`(() => { document.querySelector('[data-agent="local"]').click(); const list = document.querySelector('#models'); list.scrollTop = list.scrollHeight; })()`); } },
  'models-more': { say: standing(SONNET, 'high', ALL), until: SIX, after: async (p) => { await listOpen(p); await p.read(`document.querySelector('#models .more').click()`); } },
  'models-codex-untold': { say: standing('codex-native-thread:cli', 'high'), until: `document.querySelector('#model-name').textContent === 'Codex'`, after: listOpen },
  'models-codex': { say: standing('codex-native-thread:gpt-6-luna', 'high', null), until: `document.querySelector('#model-name').textContent === 'gpt-6-luna'`, after: listOpen },
  'models-next': { say: stepping, until: `${MODELS_UP} && ${STEPS_UP}`, after: async (p) => { await p.read(`document.querySelector('[data-id="acme:opus-5-6"]').click()`); await p.until(`document.querySelector('#next').textContent !== ''`); } },
  'effort-six': { say: standing('acme:opus-5-6', 'xhigh', ALL), until: `document.querySelector('#model-effort').textContent === 'Xhigh'`, after: listOpen },
  'effort-own': { say: standing(SONNET, 'own'), until: saidIs('None chosen'), after: listOpen },
  'effort-key': { say: standing(LOCAL, 'own'), until: saidIs('Briefy asks'), after: listOpen },
  'effort-lacks': { say: standing(SONNET, 'max'), until: saidIs('Max is chosen'), after: listOpen },
  'effort-none': { say: standing(LOCAL, 'high', []), until: saidIs('takes no effort'), after: listOpen },
  'effort-unknown': { say: standing('acme:cli', 'high', null), until: saidIs('Not every level'), after: listOpen },
  'effort-cli': { say: standing('acp:cursor:composer-3', 'max'), until: saidIs('This CLI decides'), after: listOpen },
  'effort-long-name': { say: standing(LONG, 'xhigh'), until: `document.querySelector('#model-effort').textContent === 'Xhigh'` },
  'effort-next': { say: (c) => { stepping(c); standing(SONNET, 'high')(c); }, until: `${STEPS_UP} && document.querySelector('#model-effort').textContent === 'High'`, after: async (p) => { await p.read(`document.querySelector('[data-word="low"]').click()`); await p.until(`document.querySelector('#next').textContent !== ''`); } },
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
const daemon: ScriptedClient = scriptedClient({ 'board.list': board, 'turn.cancel': true, get 'front.list'() { return fullList(on.front); }, get 'settings.get'() { return { effort: on.effort }; }, get 'settings.set'() { queueMicrotask(() => { standing(on.front, 'low')(daemon); }); return ''; }, /** Never answered: a choice stays the next one. */ 'turn.run': Promise.withResolvers().promise });

const taken = async (chrome: Parameters<typeof openPanel>[0], name: string, view: PanelView): Promise<readonly [string, boolean]> => {
  const scene = SCENES[name];
  if (scene === undefined) throw new Error(`no scene ${name}`);
  Object.assign(on, { front: SONNET, effort: 'high' });
  const panel = await openPanel(chrome, { ...view, ...(scene.page === undefined ? {} : { page: scene.page }), ...(scene.door === undefined ? {} : { door: scene.door }) });
  if (scene.door === undefined) await panel.until(`document.querySelectorAll('#rows .row').length === ${String(board.length)}`);
  scene.say?.(daemon);
  await panel.until(scene.until);
  await scene.after?.(panel);
  const file = `${name}-${String(view.width)}-${view.theme ?? 'dark'}.png`;
  writeFileSync(join(out, file), await panel.png());
  const wide = await panel.read(SIDEWAYS);
  await panel.close();
  return [`${file} does not scroll sideways`, wide === 0];
};

const views = WIDTHS.flatMap((width) => THEMES.map((theme) => ({ width, theme })));
const groups = await onStand('panel-shots', () => Promise.resolve({ close: () => Promise.resolve() }), (_s, chrome) =>
  Object.keys(SCENES).map((name) => [name, async () => {
    const checks: (readonly [string, boolean])[] = [];
    for (const view of views) checks.push(await taken(chrome, name, view));
    return held(checks);
  }] as const), { front: () => Promise.resolve(ok(daemon.client)) });
console.log(`pictures → ${out}`);
process.exit(groups.every((g) => g.samples.every((s) => s.ok)) ? 0 : 1);
