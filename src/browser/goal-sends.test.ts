// A chat's Send is off until something is written, and the words a goal writes stand beside it. The goal's own typing is
// not a change it stops for: the message goes out once, on one plan and one card. Whom it goes to is.
// A goal that ends unfinished after its send says so, for whoever would ask again.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { evaluate } from '../evals/browser-fixture.js';
import { attachTab, onStand } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';
import { goalsOn } from './goals.js';

const WORDS = 'hello there', HOST = 'chat.test';
const chatPage = (around: 'form' | 'div'): string => `<!doctype html><title>Chat</title><main><h1>Chat</h1><div id="list"></div>
<${around}><p>To <b id="to">Ada</b></p><div id="box" role="textbox" aria-label="Message" contenteditable="true"></div><button id="send" type="button" disabled>Send now</button></${around}></main><script>
const at = (id) => document.getElementById(id);
const send = async () => {
  const text = at('box').textContent, to = at('to').textContent;
  at('box').textContent = ''; at('send').disabled = true;
  await fetch('/send?' + new URLSearchParams({ to, text }));
  at('list').append(Object.assign(document.createElement('p'), { textContent: 'You: ' + text }));
};
at('box').addEventListener('input', () => { at('send').disabled = at('box').textContent === ''; });
at('box').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } });
at('send').addEventListener('click', () => { void send(); });
</script>`;

/** Longer than a run of steps is given. */
const BUSY_MS = 12_000;
/** A chat that holds its page, once, on an event of one of its controls. */
const busyPage = (id: 'box' | 'send', on: 'focus' | 'click'): string => `${chatPage('form')}<script>
at('${id}').addEventListener('${on}', () => { const until = performance.now() + ${String(BUSY_MS)}; while (performance.now() < until); }, { once: true });
</script>`;

/** How a plan sends, and the words it checks for at its end. */
type How = { /** Asked again, the planner writes and sends again, with no click into the box first. */ readonly again?: true; readonly by?: 'button' | 'key'; readonly check?: string };
/** The planner's one plan for the page, by the refs its prompt lists: written, sent, and checked at the end. */
const planOf = (prompt: string, { by = 'button', check = `You: ${WORDS}`, clicks = true }: How & { readonly clicks?: boolean }): string => {
  const ref = (line: string): string => new RegExp(`${line}[^\\n]*?\\[(e\\d+)\\]`, 'u').exec(prompt)?.[1] ?? 'none';
  const box = ref('textbox "Message"'), sends = { does: 'changes', outcome: 'sends the message' };
  return JSON.stringify({ steps: [
    ...(clicks ? [{ step: 'click', ref: box, does: 'reads' }] : []), { step: 'type', ref: box, text: WORDS },
    by === 'key' ? { step: 'key', text: 'Enter', ...sends } : { step: 'click', ref: ref('button "Send now"'), ...sends },
    { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: check },
  ] });
};

onHost('a goal sends a chat message once, on one plan and one card, and none to somebody it was not shown', async () => {
  const sent: string[] = [];
  const served = () => serveApp({
    routes: { '/form': chatPage('form'), '/plain': chatPage('div'), '/enter': chatPage('form'), '/busy': busyPage('box', 'focus'), '/pressed': busyPage('send', 'click'), '/renamed': chatPage('form'), '/again': chatPage('form'), '/unseen': chatPage('form') },
    apis: { '/send': ({ query }) => { sent.push(`${query.get('to') ?? ''}: ${query.get('text') ?? ''}`); return { status: 200, body: {} }; } },
  });
  const groups = await onStand('goal-sends', served, (s, chrome, f) => {
    const site = f.origin.replace('127.0.0.1', HOST);
    const goal = async (path: string, o: How & { readonly underCard?: () => Promise<unknown> } = {}) => {
      sent.length = 0;
      const told = { plans: 0, verdicts: 0, cards: 0 };
      const why: string[] = [];
      const goals = goalsOn({
        link: () => s.link(), caller: `sends${path}`, mode: 'browse', zoom: null, looks: null, sites: null, workflows: null,
        flows: { get: () => null, onSite: () => [], everywhere: () => [], put: () => 1, ran: () => undefined, drop: () => undefined, module: () => undefined },
        once: (prompt) => { told.plans += 1; why.push(...prompt.split('\n').filter((line) => line.startsWith('Then it stopped: '))); return Promise.resolve(ok(told.plans === 1 ? planOf(prompt, o) : o.again === true ? planOf(prompt, { ...o, clicks: false }) : '{"steps":[]}')); },
        cheap: () => { told.verdicts += 1; return Promise.resolve(ok(JSON.stringify({ pass: false, reason: 'no message was sent' }))); },
        profile: () => 'full-auto', memory: () => [], question: () => Promise.resolve(''), spent: () => 0, log: (line) => { why.push(line); },
        card: async () => { told.cards += 1; await o.underCard?.(); return 'allowed'; },
      });
      const ended = await goals.do(`Send “${WORDS}” to Ada`, `${site}${path}`);
      return { done: ended.ok && ended.value.done, line: `${path}: ${[ended.ok ? ended.value.line : ended.error, ...why].join('\n')}`, sent: [...sent], ...told };
    };
    const once = { done: true, sent: [`Ada: ${WORDS}`], plans: 1, verdicts: 0, cards: 1 };
    const sends = (path: string, by: 'button' | 'key'): readonly [string, () => Promise<ReturnType<typeof held>>] => [path, async () => {
      const got = await goal(path, { by });
      expect(got, got.line).toMatchObject(once);
      return held([['the message was sent once', true]]);
    }];
    const onPage = (path: string, js: string) => async (): Promise<void> => {
      const page = await attachTab(chrome, `${site}${path}`);
      if (page === null) throw new Error('the goal has no tab on the page');
      await evaluate(chrome, page, js);
    };
    return [
      sends('/form', 'button'), sends('/plain', 'button'), sends('/enter', 'key'),
      ['/pressed', async () => {
        const got = await goal('/pressed', { again: true });
        expect(got, got.line).toMatchObject(once);
        return held([['a press that kept its page busy is made once', true]]);
      }],
      ['/busy', async () => {
        const got = await goal('/busy');
        const page = await attachTab(chrome, `${site}/busy`);
        const how = page === null ? 'no page' : await evaluate(chrome, page, `performance.getEntriesByType('navigation')[0].type`);
        expect({ ...got, how }, got.line).toMatchObject({ ...once, how: 'navigate' });
        return held([['a page busy for a while is waited for, not loaded again', true]]);
      }],
      ['/renamed', async () => {
        const got = await goal('/renamed', { underCard: onPage('/renamed', `document.getElementById('to').textContent = 'Bob'`) });
        expect(got, got.line).toMatchObject({ done: false, sent: [], cards: 1 });
        expect(got.line).not.toContain('meant to do');
        return held([['nothing was sent', true]]);
      }],
      ['/again', async () => {
        const got = await goal('/again', { underCard: onPage('/again', `{ const next = at('send').cloneNode(true); next.addEventListener('click', () => { void send(); }); at('send').replaceWith(next); }`) });
        expect(got, got.line).toMatchObject(once);
        return held([['a Send drawn again under the card is pressed once', true]]);
      }],
      ['/unseen', async () => {
        const got = await goal('/unseen', { check: 'Delivered' });
        expect(got, got.line).toMatchObject({ done: false, sent: [`Ada: ${WORDS}`], cards: 1 });
        expect(got.line).toContain('"Send now" (meant to do: sends the message) · look at the page before doing any of them again');
        return held([['the send is named', true]]);
      }],
    ];
  }, { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
  expect(groups.flatMap((g) => g.samples.map((sample) => [sample.caseId, sample.ok]))).toEqual([['/form', true], ['/plain', true], ['/enter', true], ['/pressed', true], ['/busy', true], ['/renamed', true], ['/again', true], ['/unseen', true]]);
}, 120_000);
