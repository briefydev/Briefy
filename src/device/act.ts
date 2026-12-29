// A phone's side of a batch of acts (`drive/acts.ts`): a screen has no script to say what moved, so two reads of its
// tree say it, boxes included; another app in front is another page, another view of the app a route, and an alert a
// dialog. A phone lists no payment field, so no press is held here; the goal's own rules on a press that pays stand.
import { ok, type Result } from '../core/result.js';
import { actsOn, type Acting, type Reading } from '../drive/acts.js';
import type { FullLook } from '../drive/hands.js';
import type { DeviceFact } from './protocol.js';
import { treeless, type Node } from './tree.js';

/** How long a screen that shows nothing new is watched for a late answer. */
const ANSWER_MS = 1300;

export type PhoneDeps = Pick<Acting, 'send' | 'navigate' | 'pictures'> & {
  readonly look: () => Promise<Result<FullLook, string>>;
  /** The last read: its nodes, and the app in front. */
  readonly now: () => { readonly app: string; readonly nodes: readonly Node[] };
  readonly heard: readonly DeviceFact[];
  readonly settled: (ms: number) => Promise<Result<boolean, string>>;
  /** Until the words are on the screen, or `ms` pass: why they did not come, `''` when they did. */
  readonly text: (value: string, ms: number) => Promise<Result<string, string>>;
};

const eventsOf = (facts: readonly DeviceFact[]): ReturnType<Acting['since']> => ({
  events: facts.flatMap((f) => (f.kind === 'dialog' && f.data.open ? [{ kind: 'dialog', type: 'alert', text: f.data.text } as const] : [])),
  notes: facts.flatMap((f) => (f.kind === 'console' && f.data.level === 'error' ? [`the app logged an error: ${f.data.text}`] : [])),
});

export const phoneActs = (d: PhoneDeps): ReturnType<typeof actsOn> => {
  /** The nodes as the acts last read them: every read for a wait comes between. */
  let seen = '';
  const drawing = (): string => JSON.stringify(d.now().nodes);
  const read = async (): Promise<Result<Reading, string>> => {
    const look = await d.look();
    if (!look.ok) return look;
    const was = seen;
    seen = drawing();
    return ok({ look: look.value, tabId: 1, document: d.now().app, ...(was === '' || was === seen ? {} : { moved: 'content' }) });
  };
  /** The screen still, and watched on while it shows what it showed before the act. */
  const answered = async (ms: number): Promise<Result<boolean, string>> => {
    const until = Date.now() + Math.min(ms, ANSWER_MS);
    let still = await d.settled(ms);
    while (still.ok && still.value && drawing() === seen && Date.now() < until) still = await d.settled(ms);
    return still;
  };
  return actsOn({
    ...d,
    read,
    worded: (l) => Promise.resolve(l),
    wait: async (w, s) => {
      if (w.signal === 'text') { const came = await d.text(w.value ?? '', w.timeoutMs); return came.ok ? ok({ error: came.value }) : came; }
      const still = await (w.signal === 'idle' && s !== null ? answered(w.timeoutMs) : d.settled(w.timeoutMs));
      return still.ok ? ok({ error: still.value ? '' : 'the screen did not go still' }) : still;
    },
    heard: () => d.heard.length,
    since: (from) => eventsOf(d.heard.slice(from)),
    said: () => [],
    drawn: () => treeless(d.now().nodes),
    otherWay: () => [],
  });
};
