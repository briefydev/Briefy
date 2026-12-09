// E148's cases (2026-09-24, the owner: "the extension should be connected to any of them and then work smoothly"):
// Briefy's add-on in Firefox pairs by itself from the key, reads a feed LinkedIn-shaped (its posts under
// `display: contents`), runs the six-act goal on the list app, and photographs its own tab while that tab is not the
// one in front — Firefox's `tabs.captureTab`, where the Chrome family uses the debugger it does not have.
import { readPage } from '../../browser/read.js';
import { createFlows } from '../../drive/flows.js';
import type { Fixture } from '../app-fixture.js';
import { goalRig } from '../browser-stand.js';
import type { FirefoxCases } from '../firefox-stand.js';
import { POSTS } from '../e146/pages.js';
import { asOutcome, held, type Checks } from '../kit.js';
import type { Answer } from '../../browser/protocol.js';
import type { Result } from '../../core/result.js';
import type { Stand } from '../browser-stand.js';
import { listFlow } from '../list-app.js';

const JPEG = '/9j/';

/** Briefy's tab photographed in Firefox, a crop cut from it: the eye's way in. */
const pictured = async (s: Stand, f: Fixture): Promise<Checks & { readonly ok: boolean }> => {
  const url = `${f.origin}/list?for=picture`;
  // The caller's tab by its id, then the page read on it — loaded and settled — before the picture.
  const went = await s.link().ask({ type: 'navigate', url, caller: 'e148-picture' });
  const tabId = went.ok && went.value.of === 'navigate' ? went.value.tabId : -1;
  const page = await readPage(s.link(), url, { caller: 'e148-picture' });
  const shot = shotOf(await s.link().ask({ type: 'capture', tabId, clips: [{ x: 0, y: 0, w: 40, h: 40 }] }));
  return held([
    [`the page was read first: ${page.ok ? page.value.url : page.error}`, page.ok],
    [`its tab photographed: ${shot.said}`, shot.ok],
  ]);
};

/** A capture's answer as a check: a JPEG, with its crop cut. */
const shotOf = (shot: Result<Answer, string>): { readonly said: string; readonly ok: boolean } => {
  if (!shot.ok) return { said: shot.error, ok: false };
  if (shot.value.of !== 'capture') return { said: JSON.stringify(shot.value), ok: false };
  return { said: `${String(shot.value.image.length)} base64 chars`, ok: shot.value.image.startsWith(JPEG) && (shot.value.crops?.[0] ?? '') !== '' };
};

export const e148Cases: FirefoxCases<Fixture> = (s, _ff, f) => [
  ['e148-paired', () => Promise.resolve(held([[`paired from Firefox: ${s.logged.find((l) => l.includes('connected from')) ?? '(no line)'}`, s.logged.some((l) => l.includes('connected from Firefox'))]]))],
  ['e148-reads', async () => {
    const page = await readPage(s.link(), `${f.origin}/contents`, { caller: 'e148-read' });
    const text = page.ok && 'lines' in page.value ? page.value.lines.join(' / ') : page.ok ? '' : page.error;
    return held(POSTS.map((p) => [`"${p}" is read in Firefox: ${text}`, text.includes(p)]));
  }],
  ['e148-goal', async () => {
    const r = goalRig(s, { caller: 'e148-goal', plan: listFlow, flows: createFlows() });
    const o = asOutcome(await r.goals.do('add Buy milk, then save the theme Dark', `${f.origin}/list`));
    return held([[`the six acts ran in Firefox: ${o.line}`, o.done]]);
  }],
  ['e148-picture', () => pictured(s, f)],
];
