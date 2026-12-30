// What a tab pushed, in words and as a flow keeps it: each fact a line for whoever reads the goal's screen, and a request
// with its verb for a replay.
import type { Request } from '../drive/flows.js';
import { nativeSaid } from './dialogs.js';
import type { Fact } from './protocol.js';

const STATUS_FAILED = 0;

/** A request as the flow records it (T8): only a fact that carries its verb — an extension from before T8
 *  says none, and a request with no verb is not one to replay. */
export const requestOf = (f: Fact): Request | null => (f.kind === 'network' && f.data.method !== undefined ? { method: f.data.method, url: f.data.url, type: f.data.type ?? 'other' } : null);

/** A fact as the validator reads it; one of a frame's says the frame first. */
export const factSaid = (f: Fact, frame?: number): string => `${frame === undefined ? '' : `f${String(frame)}: `}${factWords(f)}`;
/** A page's own dialog as the validator reads it; a native box (T40) is `nativeSaid`'s. */
const dialogSaid = (d: Extract<Fact, { kind: 'dialog' }>['data']): string => (d.native === true ? nativeSaid(d) : d.open ? `dialog opened: "${d.text}${d.cut === undefined ? '' : '…'}"${countSaid(d.cut)}` : 'dialog closed');
/** What a page's cut text left out, said after it. */
const countSaid = (cut: number | undefined): string => (cut === undefined ? '' : ` (+${String(cut)} characters)`);
type HandFact = Extract<Fact, { kind: 'said' | 'opened' | 'download' }>;
const isHandFact = (f: Fact): f is HandFact => f.kind === 'said' || f.kind === 'opened' || f.kind === 'download';
const factWords = (f: Fact): string => (isHandFact(f) ? handsSaid(f) : pageFactWords(f));
const pageFactWords = (f: Exclude<Fact, HandFact>): string => {
  switch (f.kind) {
    case 'route':
      return `route → ${f.data.url}`;
    case 'dialog':
      return dialogSaid(f.data);
    case 'idle':
      return 'idle';
    case 'loaded':
      return 'loaded';
    case 'count':
      return `count ${f.data.selector} = ${String(f.data.n)}`;
    case 'console':
      return `console ${f.data.level}: ${f.data.text}${f.data.cut === undefined ? '' : '…'}${countSaid(f.data.cut)}`;
    case 'network':
      return `${f.data.status === STATUS_FAILED ? 'request failed' : String(f.data.status)} ${f.data.url}`;
  }
};

/** What the browser's own hands left (2026-09-24): an act's words, a tab opened, a file saved. */
const handsSaid = (f: HandFact): string => {
  if (f.kind === 'said') return f.data.text;
  if (f.kind === 'opened') return `a new tab opened: ${f.data.url}`;
  return `download ${f.data.state}: ${f.data.name}${f.data.path === undefined ? '' : ` → ${f.data.path}`}`;
};
