import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { answer, NUMBERS } from './protocol.js';

/** Use the normal extension build, stopping before worker startup or browser listeners are installed. */
const built = (file: string): string => readFileSync(join(process.env['BRIEFY_TEST_EXTENSION_DIST'] ?? fileURLToPath(new URL('../../extension/dist/', import.meta.url)), file), 'utf8');
const source = built('background.js');
const startup = source.indexOf('\nchrome.runtime.onInstalled.addListener');
if (startup === -1) throw new Error('background worker startup boundary is missing');
const definitions = source.slice(0, startup).replace(/^import .*;\r?$/gmu, '');
const parsed = (request: unknown): unknown => runInNewContext(`${definitions}\nmessageOf(raw)`, { raw: JSON.stringify(request) });
const requests = [
  { type: 'snapshot', id: 1, tabId: 7, frame: 3, filter: 'interactive' },
  { type: 'snapshot', id: 3, tabId: 7, filter: 'interactive', plain: true },
  { type: 'run', id: 2, tabId: 7, frame: 3, steps: [{ step: 'click', ref: 'f3.e2' }] },
];

describe('the extension worker observation parser', () => {
  it('preserves a preflight refusal and completed prefix through segment forwarding and the wire schema', async () => {
    const got = { of: 'run', done: 1, error: 'step 2 click: target changed', facts: [], needsObservation: true };
    const segment = { tabId: 7, at: 3, ran: { got, done: got.done }, facts: [] };
    const pages = built('pages.js').replace(/^import .*;\r?$/gmu, '').replace(/^export /gmu, '');
    const forwarded: unknown = await runInNewContext(`${pages}\nafterSegment(fixture)`, { fixture: segment });
    expect(answer.parse(forwarded)).toEqual({ ...got, done: 4 });
    expect(answer.safeParse({ ...got, needsObservation: false }).success).toBe(false);
  });

  it.each(requests)('preserves omitted, empty and original bindings on $type', (request) => {
    expect(parsed(request)).toEqual(request);
    for (const observations of [{}, { e1: 'document-a:1', 'f3.e2': 'document-b:4' }]) {
      const bound = { ...request, observations };
      expect(parsed(bound)).toEqual(bound);
    }
  });

  it.each(requests)('rejects malformed $type bindings instead of dropping their protection', (request) => {
    for (const observations of [null, [], ['document-a:1'], 'document-a:1', 123, true, { e1: 123 }, { e1: 'document-a:1', 'f3.e2': null }]) {
      expect(parsed({ ...request, observations })).toBeNull();
    }
  });
});

describe('the numbers a daemon says', () => {
  it('are taken from one that does not say how long an unanswered act is watched, with no watch', () => {
    const { answerMs, ...older } = { type: 'welcome', ...NUMBERS };
    expect(parsed({ ...older, answerMs })).toEqual({ ...older, answerMs });
    expect(parsed(older)).toEqual({ ...older, answerMs: 0 });
  });
});

describe('what started the extension worker', () => {
  it.each([
    [{ reason: 'install' }, 'installed'], [{ reason: 'chrome_update' }, 'the browser was updated'],
    [{ reason: 'update', previousVersion: '1.0.0' }, 'updated'], [{ reason: 'update', previousVersion: '1.0.1' }, 'loaded again'],
  ])('is read off the browser: %j is "%s"', (installed, said) => {
    const chrome = { runtime: { getManifest: () => ({ version: '1.0.1' }) } };
    expect(runInNewContext(`${definitions}\nwokeBy(installed)`, { chrome, installed })).toBe(said);
  });
});

describe('the extension worker before the user agreed', () => {
  const agreement = built('agreed.js').replace(/^import .*;\r?$/gmu, '').replace(/^export /gmu, '');
  /** What the worker does, as it tries to connect or on this call, on a profile that keeps this. */
  const connecting = async (kept: Readonly<Record<string, unknown>>, call = 'connect()'): Promise<readonly string[]> => {
    const did: string[] = [];
    const chrome = {
      storage: { local: { get: () => Promise.resolve(kept), set: (v: object) => { did.push(`keeps ${Object.keys(v).join()}`); return Promise.resolve(); } } },
      runtime: { sendNativeMessage: () => { did.push('asks for the key'); return Promise.resolve({ error: 'none' }); }, openOptionsPage: () => { did.push('opens the page'); return Promise.resolve(); } },
    };
    await runInNewContext(`${agreement}\n${definitions}\n${call}`, { chrome, setTimeout: () => 0 });
    return did;
  };

  it('asks Briefy for nothing and keeps nothing', async () => {
    expect(await connecting({})).toEqual([]);
  });

  it.each([['agreed on the page', { agreed: true }], ['was here before the page', { link: { state: 'connected', tabs: 1, at: 0 } }]])('connects a profile that %s', async (_how, kept) => {
    expect(await connecting(kept)).toEqual(['asks for the key', 'keeps host', 'keeps link']);
  });

  it.each([['install', ['opens the page']], ['update', ['opens the page']], ['chrome_update', []]])('asks on the page after: %s', async (reason, does) => {
    expect(await connecting({}, `firstRun({ reason: '${reason}' })`)).toEqual(does);
  });

  it('opens no page on an update of an extension that was in use', async () => {
    expect(await connecting({ link: {} }, `firstRun({ reason: 'update' })`)).toEqual(['asks for the key', 'keeps host', 'keeps link']);
  });
});
