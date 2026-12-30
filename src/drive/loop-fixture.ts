// A goal's loop on a scripted page with a scripted model: what each was told, and what went out.
import { err, ok } from '../core/result.js';
import type { Field, Ref } from '../browser/protocol.js';
import { BROWSER_GOAL, BROWSER_WORDS } from '../browser/words.js';
import type { Profile } from '../harness/modes.js';
import type { PermissionRequest } from '../workers/adapter.js';
import type { CardSaid } from './cards.js';
import type { Ask } from './drive.js';
import type { Kept } from './flows.js';
import type { ActingHands, ActStep, FullLook, Outcome, Receipt } from './hands.js';
import { runLoop, type Ended, type LoopDeps } from './loop.js';
import { personWait } from './person-wait.js';
import type { GoalSaid } from './talk.js';
import { fingerprint } from './tree.js';

export const SITE = 'https://app.example/list';
const LINE = /^(\S+) "([^"]*)" \[(e\d+)\](?: = "([^"]*)")?/u;

/** `pays`: the refs whose press submits a payment field; `payment`: the page holds one. */
export type Page = { url: string; lines: string[]; readonly pays?: readonly string[]; readonly payment?: true; /** The browser's error page. */ unread?: true; /** Rows the list had no room for. */ past?: string[]; /** The refs of rows inside an editor. */ readonly typed?: readonly string[]; /** The words of the row each ref stands in. */ rows?: Readonly<Record<string, string>>; /** As the browser names the page (`FullLook`). */ load?: string; document?: string };
/** What the page does with one act: it may change `page`, and says what it saw. */
export type OnAct = (s: ActStep, page: Page) => (Outcome & Partial<Pick<Receipt, 'events'>>) | undefined;
/** A move, or `late`: no answer came in time. */
export type Script = { /** The answer is checked once more, as a task's is. */ readonly checksAnswer?: true; /** What became of code an earlier goal left on the page. */ readonly left?: string; /** The browser reports what its pages save. */ readonly reportsFiles?: () => boolean; /** The acts that reached the goal before. */ readonly kept?: Kept; /** What the page has done by the time it is read again. */ readonly settled?: (page: Page) => void; readonly page?: Page; readonly moves: readonly unknown[]; readonly on?: OnAct; readonly card?: CardSaid; readonly answer?: string; readonly profile?: Profile; readonly login?: boolean; readonly ask?: Partial<Ask>; readonly calledAt?: number; readonly downloaded?: readonly string[]; readonly took?: LoopDeps['took']; /** What happens while the user looks at a card. */ readonly meanwhile?: (page: Page) => void };

const refsIn = (line: string, page: Page): readonly Ref[] => {
  const [, role = '', name = '', ref = '', value] = LINE.exec(line) ?? [];
  if (ref === '') return [];
  const guard = [role, name, value, page.rows?.[ref]].join('|');
  return [{ ref, role, name, ...(value === undefined ? {} : { value }), box: { x: 0, y: 0, w: 10, h: 10 }, guard, ...(page.pays?.includes(ref) === true ? { pays: true as const } : {}) }];
};
const lookOf = (page: Page): FullLook => {
  const refs = page.lines.flatMap((l) => refsIn(l, page));
  return { kept: { tabId: 1, route: 0, routes: {}, refs, lines: [...page.lines], fingerprint: fingerprint(page.lines), ...(page.payment === undefined ? {} : { payment: page.payment }) }, diff: [], text: page.lines.join('\n'), title: 'Fixture', where: page.url, ...(page.unread === true ? { unread: true as const } : {}), load: page.load, document: page.document, all: [...page.lines, ...(page.past ?? [])], fields: refs.flatMap(({ ref, role, name, value }): Field[] => (page.typed?.includes(ref) === true ? [{ ref, role, name, typed: true as const }] : value === undefined ? [] : [{ ref, role, name, value }])) };
};

export type Played = { readonly ended: Ended; readonly said: readonly string[]; readonly sent: readonly (readonly ActStep[])[]; readonly cards: readonly PermissionRequest[]; readonly asked: readonly string[] };
export const played = async (script: Script): Promise<Played> => {
  const page = script.page ?? { url: SITE, lines: ['textbox "New item" [e1]', 'button "Add" [e2]', 'text "nothing yet" [e3]'] };
  const said: string[] = [], sent: ActStep[][] = [], cards: PermissionRequest[] = [], asked: string[] = [];
  const receipt = (s: ActStep): Receipt => {
    const before = JSON.stringify(page), r = script.on?.(s, page);
    return { step: s, events: s.step === 'navigate' && page.url === s.url ? [{ kind: 'page', url: page.url }] : [], ...(r ?? { outcome: JSON.stringify(page) === before ? 'nothing changed' : 'changed' }) };
  };
  const stops = (r: Receipt): boolean => ['failed', 'held', 'not as expected'].includes(r.outcome) || (r.outcome === 'nothing changed' && r.step.step === 'click') || r.events.some((e) => ['page', 'tab', 'dialog'].includes(e.kind));
  const hands: ActingHands = {
    where: () => page.url,
    navigate: () => Promise.resolve(err('the loop sends a navigate as a step')),
    run: () => Promise.resolve(err('the loop sends acts')),
    facts: () => [],
    close: () => undefined,
    ...(script.left === undefined ? {} : { left: script.left }),
    downloaded: () => script.downloaded ?? [],
    reportsFiles: () => script.reportsFiles?.() === true,
    look: () => { script.settled?.(page); return Promise.resolve(ok(lookOf(page))); },
    act: (steps) => {
      sent.push([...steps]);
      const receipts: Receipt[] = [], was = [...page.lines];
      for (const s of steps) {
        const r = receipt(s);
        receipts.push(r);
        if (stops(r)) break;
      }
      return Promise.resolve(ok({ receipts, page: { full: false, lines: page.lines.filter((l) => !was.includes(l)).map((l) => `+ ${l}`) }, look: lookOf(page), pictures: [] }));
    },
  };
  const moves = [...script.moves];
  const d: LoopDeps = {
    words: BROWSER_WORDS, workflows: null, memory: () => [], log: () => undefined,
    profile: () => script.profile ?? 'manual',
    login: () => script.login === true,
    card: (req) => { cards.push(req); script.meanwhile?.(page); return Promise.resolve(script.card ?? 'allowed'); },
    question: (what) => { asked.push(what); return Promise.resolve(script.answer ?? ''); },
    image: () => Promise.resolve(null),
    ...(script.took === undefined ? {} : { took: script.took }), checksAnswer: script.checksAnswer,
    talk: {
      signal: () => new AbortController().signal,
      say: (now: GoalSaid) => {
        said.push(now.text);
        const move = moves.shift();
        if (move === 'late') return Promise.resolve(err({ why: 'no answer in time', over: false }));
        return Promise.resolve(move === undefined ? err({ why: 'the script ran out', over: true }) : ok({ move: BROWSER_GOAL.shape.parse(move) }));
      },
    },
  };
  const person = personWait({ ...d, calledAt: script.calledAt });
  const ended = await runLoop({ ...d, card: person.card, question: person.question }, { goal: 'add milk to the list', start: page.url, kind: 'do', mode: 'chat', ...script.ask }, hands, { first: lookOf(page), person, kept: script.kept ?? null });
  return { ended, said, sent, cards, asked };
};
