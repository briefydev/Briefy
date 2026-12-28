// The options page: once, after an install, what the extension reads and where that goes, with the button that agrees; and
// from then on what the link to Briefy is doing, as the worker keeps reporting it, with what to install where no Briefy
// was ever found. The browser hands the worker its key, so nothing is typed here.
import { agree, agreed, isAgreeing } from './agreed.js';
import { drawSteps, NEEDS_BRIEFY } from './get-briefy.js';
import { isRecord, must } from './page.js';

type Kept = { readonly state: string; readonly tabs: number; readonly host: string; readonly token: string };

/** What the worker keeps, read whole: the link's state and tabs, the host's last word, the token it holds. */
const keptOf = (got: unknown): Kept => {
  const g = isRecord(got) ? got : {};
  const link = isRecord(g['link']) ? g['link'] : {};
  return { state: typeof link['state'] === 'string' ? link['state'] : '', tabs: typeof link['tabs'] === 'number' ? link['tabs'] : 0, host: typeof g['host'] === 'string' ? g['host'] : '', token: typeof g['token'] === 'string' ? g['token'] : '' };
};

/** Where the link stands, and the browser's own word where it found no Briefy to ask. */
const lineOf = (k: Kept): string => {
  if (k.state === 'connected') return `Connected to Briefy, ${String(k.tabs)} tab${k.tabs === 1 ? '' : 's'} open.\nClick Briefy’s icon in the toolbar to talk to it.`;
  const why = k.host === '' ? '' : `\nThe browser says: ${k.host}`;
  if (k.token !== '') return `Not connected. Run briefy in a terminal; this page changes by itself.${why}`;
  return `Looking for Briefy on this computer. This page changes by itself once it is found.${why}`;
};

const show = async (): Promise<void> => {
  const yes = await agreed();
  must('ask').hidden = yes;
  must('link').hidden = !yes;
  if (!yes) return;
  const k = keptOf(await chrome.storage.local.get(['link', 'token', 'host']));
  must('status').textContent = lineOf(k);
  must('needs').hidden = k.state === 'connected' || k.token !== '';
};

must('what').textContent = NEEDS_BRIEFY;
drawSteps(must('get'));
must('agree').addEventListener('click', () => {
  void agree().then(show).then(() => { must('link-title').focus(); });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (isAgreeing(changes, area) || (area === 'local' && ('link' in changes || 'host' in changes))) void show();
});
void show();
