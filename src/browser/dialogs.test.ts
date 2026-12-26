import { describe, expect, it } from 'vitest';
import { answerFor, DEFAULT_ANSWER, dialogAnswered, dialogOpened, kindOf, openedNative, splitAtDialog } from './dialogs.js';
import { fact, step, type Step } from './protocol.js';
import { serveApp } from '../evals/app-fixture.js';
import { evaluate } from '../evals/browser-fixture.js';
import { attachTab, onStand, untilMs } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

const CLICK: Step = { step: 'click', ref: 'e7' };
const WAIT: Step = { step: 'wait', signal: 'idle' };
const CHECK: Step = { step: 'expect', fact: 'text', value: 'Saved' };
const ACCEPT: Step = { step: 'dialog', answer: 'accept' };
const GIVEN: Step = { step: 'dialog', answer: 'accept', text: 'Ada' };

describe('native dialogs (T40)', () => {
  it('defaults: an alert and a leave-page box accepted, a confirm and a prompt dismissed', () => {
    expect(DEFAULT_ANSWER).toEqual({ alert: 'accept', beforeunload: 'accept', confirm: 'dismiss', prompt: 'dismiss' });
    expect(answerFor('confirm', null)).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('alert', null)).toEqual({ answer: 'accept', params: { accept: true } });
    expect(answerFor('beforeunload', null)).toEqual({ answer: 'accept', params: { accept: true } });
  });

  it('a standing step answers the box its way; a prompt accepted is given the step\'s text, and nothing else is', () => {
    expect(answerFor('confirm', ACCEPT)).toEqual({ answer: 'accept', params: { accept: true } });
    expect(answerFor('alert', { step: 'dialog', answer: 'dismiss' })).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('prompt', GIVEN)).toEqual({ answer: 'accept', params: { accept: true, promptText: 'Ada' } });
    expect(answerFor('prompt', { step: 'dialog', answer: 'dismiss', text: 'Ada' })).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('confirm', GIVEN)).toEqual({ answer: 'accept', params: { accept: true } });
  });

  it('the kind is one of the four the browser names, or none', () => {
    expect(kindOf('confirm')).toBe('confirm');
    expect(kindOf('beforeunload')).toBe('beforeunload');
    expect(kindOf('toast')).toBeNull();
    expect(kindOf(undefined)).toBeNull();
  });

  it('a program is cut at its first dialog step: the steps before it, the step, the rest', () => {
    expect(splitAtDialog([CLICK, WAIT, CHECK])).toEqual({ before: [CLICK, WAIT, CHECK], dialog: null, rest: [] });
    expect(splitAtDialog([CLICK, ACCEPT, WAIT, CHECK])).toEqual({ before: [CLICK], dialog: ACCEPT, rest: [WAIT, CHECK] });
    expect(splitAtDialog([ACCEPT, CLICK])).toEqual({ before: [], dialog: ACCEPT, rest: [CLICK] });
    expect(splitAtDialog([CLICK, ACCEPT, CLICK, GIVEN, WAIT])).toEqual({ before: [CLICK], dialog: ACCEPT, rest: [CLICK, GIVEN, WAIT] });
  });

  it('the two facts are the contract\'s, and the opened one is what ends a batch', () => {
    const opened = dialogOpened('confirm', 'Delete it?');
    const answered = dialogAnswered('confirm', 'Delete it?', 'dismiss');
    expect(fact.safeParse(opened).success).toBe(true);
    expect(fact.safeParse(answered).success).toBe(true);
    expect(opened).toEqual({ kind: 'dialog', data: { open: true, text: 'Delete it?', native: true, kind: 'confirm' } });
    expect(answered).toEqual({ kind: 'dialog', data: { open: false, text: 'Delete it?', native: true, kind: 'confirm', answer: 'dismiss' } });
    expect(openedNative([{ kind: 'idle', data: { ms: 5 } }, opened, answered])).toBe(true);
    expect(openedNative([answered])).toBe(false);
    expect(openedNative([{ kind: 'dialog', data: { open: true, text: 'Are you sure? Yes No' } }])).toBe(false);
  });

  it('the dialog step is the page\'s grammar: an answer, and a text for a prompt', () => {
    expect(step.safeParse(ACCEPT).success).toBe(true);
    expect(step.safeParse(GIVEN).success).toBe(true);
    expect(step.safeParse({ step: 'dialog', answer: 'ok' }).success).toBe(false);
    expect(step.safeParse({ step: 'dialog' }).success).toBe(false);
  });
});

const ASKS = `<!doctype html><title>Asks</title><main><input aria-label="Name"><button>Delete</button></main><script>
document.querySelector('button').addEventListener('click', () => { confirm('Delete it?'); });
</script>`;
/** Its own site: one that a box has stopped before is run on with the debugger attached, and its boxes are answered. */
const FRAMED_HOST = 'framed.test';
/** The same in a frame, on a page whose own button keeps it busy for longer than a run of steps is given. */
const FRAMED = `<!doctype html><title>Framed</title><main><button>Work</button><iframe src="/" title="Asks"></iframe></main><script>
document.querySelector('button').addEventListener('click', () => { const until = performance.now() + 12000; while (performance.now() < until); });
</script>`;
const STOPPED = { ok: true, value: { of: 'run', done: 1, error: 'step 2 click: the tab does not answer — a native dialog stands in it' } };
const DELETES: Step[] = [{ step: 'type', role: 'textbox', name: 'Name', text: 'Ada' }, { step: 'click', role: 'button', name: 'Delete' }, WAIT];

// A tab of the user's has no debugger attached, so its box is known by the page's own word alone.
onHost('a tab stopped by a box nobody can answer is loaded again, and is not taken for one the next time it is slow', async () => {
  const groups = await onStand('dialogs', () => serveApp({ routes: { '/': ASKS, '/framed': FRAMED } }), (s, chrome, f) => {
    /** A page opened as the user opens one: read by an expression, and run on as a goal does. */
    const opened = async (address: string, title: string) => {
      const options = `chrome-extension://${chrome.extensionId}/options.html`;
      for (const url of [options, address]) await chrome.cdp.call('Target.createTarget', { url });
      const worker = await attachTab(chrome, options), page = await attachTab(chrome, address);
      if (worker === null || page === null) throw new Error('the pages did not open');
      const read = (expression: string): Promise<unknown> => evaluate(chrome, page, expression);
      await untilMs(async () => (await read(`document.title === '${title}' && document.readyState`)) === 'complete', 10_000);
      const tabId = Number(await evaluate(chrome, worker, `chrome.tabs.query({}).then((tabs) => tabs.find((t) => t.title === '${title}')?.id ?? -1)`));
      const run = (steps: Step[], frame?: number) => s.link().ask({ type: 'run', tabId, steps, ...(frame === undefined ? {} : { frame }) }, { extraMs: 5000 });
      return { read, run, tabId };
    };
    return [
      ['box', async () => {
        const { read, run } = await opened(`${f.origin}/`, 'Asks');
        expect(await run(DELETES)).toMatchObject(STOPPED);
        expect(await read(`[performance.getEntriesByType('navigation')[0].type, document.querySelector('input').value]`)).toEqual(['reload', '']);
        return held([['the page answers again', true]]);
      }],
      ['box in a frame, then a busy page', async () => {
        const { read, run, tabId } = await opened(`${f.origin.replace('127.0.0.1', FRAMED_HOST)}/framed`, 'Framed');
        const tree = await s.link().ask({ type: 'snapshot', tabId, filter: 'interactive' });
        const frame = tree.ok && tree.value.of === 'snapshot' ? tree.value.refs.find((ref) => ref.holds !== undefined)?.holds : undefined;
        if (frame === undefined) throw new Error('the page lists no frame');
        expect(await run(DELETES, frame)).toMatchObject(STOPPED);
        await read('window.kept = true');
        expect(await run([{ step: 'click', role: 'button', name: 'Work' }, WAIT])).toMatchObject({ ok: true, value: { of: 'run', done: 2, error: '' } });
        expect(await read('window.kept')).toBe(true);
        return held([['the busy page is waited for', true]]);
      }],
    ];
  }, { args: [`--host-resolver-rules=MAP ${FRAMED_HOST} 127.0.0.1`] });
  expect(groups.flatMap((g) => g.samples.map(({ ok }) => ok))).toEqual([true, true]);
}, 120_000);
