// **A site off the list is a card of the chat's**, as a worker's is (`harness/egress-policy.ts`), asked once a site in a
// turn, those wanted together on one card, and not at all where an "always for this repo" covers it: one given while the
// card is up is its yes. Nothing reads what passes there, so the card says a yes lets the command write there too: a code
// host reached by its address, or one of the person's own, takes a push on it.
// **A card goes with the commands it was for**: once each has ended, nothing waits on its answer, so it comes down and
// lets nothing through. Nobody said no: a later command that wants the site asks again.
import { SITE_CARD_GATHER_MS } from '../core/budgets.js';
import { sleep } from '../core/time.js';
import { siteGranted, siteTarget } from '../memory/grants.js';
import type { OwnCall } from '../providers/types.js';
import type { ToolContext } from './types.js';

type Site = { readonly host: string; readonly port: number };
/** A line's answer on a site off the list: its card. */
export type Reach = (site: Site) => Promise<boolean>;
/** A command of the chat's that may be what reaches a site, by its call's id. */
export type Running = { readonly id: string; readonly command: string };
/** A card's wait: the commands it held, and what came of it, null while it is open. */
type Wait = { readonly site: string; readonly ids: readonly string[]; readonly from: number; readonly card: Card | undefined; end: { readonly at: number; readonly answer: string } | null };
export type SiteCards = {
  readonly reach: Reach;
  /** What a command's model is told of the cards that held it, or null: its own time limit ran meanwhile, and a site
   *  that only waited for an answer was reported as down. */
  readonly waited: (id: string) => string | null;
  /** The command ended: each open card only it was waiting on comes down. */
  readonly over: (id: string) => void;
};
/** A site wanted, and the commands waiting on it, by id. */
type Wanted = { readonly at: Site; readonly waiting: Map<string, string> };
/** One card: the sites it asks for, by name, whether it is up yet, and what takes it down. */
type Card = { readonly sites: Map<string, Wanted>; readonly close: AbortController; up: boolean };
const cardFor = (sites: Card['sites']): Card => ({ sites, close: new AbortController(), up: false });
type Answers = ReadonlyMap<Wanted, Promise<string>>;
/** A card that still takes sites, and what each will be answered. */
type Gathering = { readonly card: Card; readonly asked: Promise<Answers> };
/** Waits on a card reached while no command ran: nothing here hears it end, so its card stands until the turn's end. */
const UNHEARD = '';

const SECOND_MS = 1000;
const ANSWERED: Readonly<Record<string, string>> = { y: 'The user said yes: if the command failed for want of that site, run it again.', n: 'The user said no to that site.' };

/** The answer that puts a card for several sites again as one for each. */
export const EACH = 'ask one by one';
/** What it wants, one site or each it named: a yes is for those alone. */
const wants = (sites: readonly string[]): string => {
  const [only = ''] = sites;
  if (sites.length === 1) return `${only}, a site off Briefy’s list. Briefy does not read what it sends there, so a yes lets it write there too: a push, a post, a publish. Allow it?`;
  return `${String(sites.length)} sites off Briefy’s list: ${sites.join(', ')}. Briefy does not read what it sends there, so a yes lets it write to each of them too: a push, a post, a publish. Allow all ${String(sites.length)}?`;
};
/** Who asks: the one command running, or each it may be, since a harness's commands share one way out. The sites and the
 *  question come first: a card too long for the screen counts what is below, and that is the command's end. */
export const cardOf = (sites: readonly string[], running: readonly Running[]): string => {
  const who = running.length === 0 ? 'Something the chat started, no command of its own running now,' : running.length === 1 ? 'A command the chat runs' : `One of ${String(running.length)} commands the chat runs`;
  const which = running.length === 0 ? '' : `\n${running.length === 1 ? 'The command' : 'The commands'}: ${running.map((r) => `“${r.command}”`).join('\n')}`;
  return `${who} wants to reach ${wants(sites)}${which}`;
};
/** The commands waiting on any of a card's sites, each once. */
const commandsOf = (card: Card): readonly Running[] => [...new Map([...card.sites.values()].flatMap(({ waiting }) => [...waiting]))].flatMap(([id, command]) => (id === UNHEARD ? [] : [{ id, command }]));

/** `running`: the commands that may be what reaches a site now. `hold`: told of each wait on a card, for the clock that
 *  would end the command meanwhile. `asking`: the turn a card asks in, by the commands that wait on it. */
export const siteCards = (
  context: () => ToolContext,
  running: () => readonly Running[],
  { hold = () => undefined, asking = (ctx) => ctx }: { readonly hold?: (until: Promise<unknown>) => void; readonly asking?: (ctx: ToolContext, ids: readonly string[]) => ToolContext } = {},
): SiteCards => {
  /** Each site's answer in this turn, and the card that has yet to give it. */
  const said = new Map<string, Promise<string>>(), open = new Map<string, Card>();
  let waits: Wait[] = [], turn = '', next: Gathering | null = null, last: Promise<unknown> = Promise.resolve();
  const forget = (card: Card, site: string): void => {
    if (open.get(site) !== card) return;
    open.delete(site);
    said.delete(site);
  };
  /** A card goes up for its sites as they stand, never to change: its answer is for the sites the person read. */
  const putUp = async (ctx: ToolContext, card: Card): Promise<string> => {
    const sites = [...card.sites.keys()], waiting = commandsOf(card);
    card.up = true;
    for (const site of sites) open.set(site, card);
    try {
      return await asking(ctx, waiting.map(({ id }) => id)).ask(cardOf(sites, waiting), sites.length === 1 ? ['y', 'n'] : ['y', 'n', EACH], { signal: card.close.signal, sites: { repo: ctx.repo, at: [...card.sites.values()].map(({ at }) => at) } });
    } finally { for (const site of sites) if (open.get(site) === card) open.delete(site); }
  };
  const granted = (ctx: ToolContext, at: Site): boolean => siteGranted(ctx.store, { repo: ctx.repo, ...at });
  /** Each site's answer: yes at once where a grant came to cover it before its card went up, else off that card, or off
   *  one of its own where the person asked for that. A site nothing waits on any more gets none. */
  const answersOn = (card: Card): Answers => {
    const ctx = context(), answers = new Map<Wanted, Promise<string>>();
    if (ctx.turnId !== turn) return answers;
    for (const [site, wanted] of card.sites) if (granted(ctx, wanted.at)) { answers.set(wanted, Promise.resolve('y')); open.delete(site); card.sites.delete(site); }
    if (card.sites.size === 0) return answers;
    const given = putUp(ctx, card), alone = (site: string, wanted: Wanted): Promise<string> | string => (wanted.waiting.size > 0 ? putUp(ctx, cardFor(new Map([[site, wanted]]))) : '');
    for (const [site, wanted] of card.sites) answers.set(wanted, given.then((answer) => (answer === EACH ? alone(site, wanted) : answer)));
    return answers;
  };
  /** **One card for the sites asked for together**: it takes them for a moment, and until the cards before it are all
   *  answered. */
  const gathering = (): Gathering => {
    const card = cardFor(new Map()), before = last;
    const asked = (async (): Promise<Answers> => {
      await Promise.all([sleep(SITE_CARD_GATHER_MS), before]);
      if (next?.card === card) next = null;
      return answersOn(card);
    })();
    last = asked.then((answers) => Promise.allSettled(answers.values()), () => undefined);
    return { card, asked };
  };
  const raised = (ctx: ToolContext, at: Site): Promise<string> => {
    next ??= gathering();
    const { card, asked } = next, site = siteTarget(at.host, at.port), wanted: Wanted = { at, waiting: new Map() };
    const answer = asked.then((answers) => answers.get(wanted) ?? '');
    /** Only the person's yes or no is kept for the turn: a card that closed without one is asked again. A yes a grant
     *  gave is the grant's to keep: once you revoke it, the site asks again. */
    const settled = (given?: string): void => { if (said.get(site) === answer && (ANSWERED[given ?? ''] === undefined || granted(ctx, at))) said.delete(site); };
    card.sites.set(site, wanted);
    open.set(site, card);
    said.set(site, answer);
    void answer.then(settled, () => { settled(); });
    return answer;
  };
  const waitsOn = (site: string, answer: Promise<string>): void => {
    const now = running(), card = open.get(site), wait: Wait = { site, ids: now.map((r) => r.id), from: Date.now(), card, end: null };
    for (const { id, command } of now.length === 0 ? [{ id: UNHEARD, command: '' }] : now) card?.sites.get(site)?.waiting.set(id, command);
    const ended = (given: string): void => { wait.end = { at: Date.now(), answer: given }; };
    waits.push(wait);
    hold(answer.then(ended, () => { ended(''); }));
  };
  return {
    reach: async ({ host, port }) => {
      const ctx = context(), site = siteTarget(host, port);
      if (ctx.turnId !== turn) { said.clear(); open.clear(); waits = []; next = null; turn = ctx.turnId; }
      if (granted(ctx, { host, port })) return true;
      const answer = said.get(site) ?? raised(ctx, { host, port });
      waitsOn(site, answer);
      return await answer === 'y';
    },
    waited: (id) => {
      const longest = new Map<string, { readonly ms: number; readonly wait: Wait }>();
      for (const wait of waits) {
        const { site, ids, from, end } = wait, ms = (end?.at ?? Date.now()) - from;
        if (ids.includes(id) && ms >= SECOND_MS && ms > (longest.get(site)?.ms ?? 0)) longest.set(site, { ms, wait });
      }
      const lines = [...longest].map(([site, { ms, wait: { card, end } }]) => `Briefy ${card?.up === false ? 'had yet to ask' : 'asked'} the user about ${site} while this ran and held the connection for ${String(Math.round(ms / SECOND_MS))} s. A time limit the command sets itself ran meanwhile, so a timeout here does not mean the site is down. ${end === null ? 'No answer yet: its card closes when the command ends, and running it again asks again.' : ANSWERED[end.answer] ?? 'Its card closed with no answer: running it again asks again.'}`);
      return lines.length === 0 ? null : lines.join('\n');
    },
    over: (id) => {
      for (const card of new Set(open.values())) {
        for (const { waiting } of card.sites.values()) waiting.delete(id);
        const idle = [...card.sites].flatMap(([site, { waiting }]) => (waiting.size === 0 ? [site] : []));
        // A card that is up keeps every site it names until nothing waits on any; one still gathering drops each such site.
        if (card.up && idle.length < card.sites.size) continue;
        for (const site of idle) { forget(card, site); if (!card.up) card.sites.delete(site); }
        if (card.up) card.close.abort();
      }
    },
  };
};

/** The turn as the one command waiting on a card asks in it: its card names its call, whose row then says it waits on you. None is
 *  named where it may be another's. */
const askingAs = (ctx: ToolContext, [id, ...others]: readonly string[]): ToolContext =>
  id === undefined || others.length > 0 ? ctx : { ...ctx, ask: (text, options, extra) => ctx.ask(text, options, { ...extra, callId: id }) };

/** **The cards of a harness that runs its own commands**, one way out for all of them: told as each starts and ends. One
 *  left running stays among those a site may be for until its harness says it is over. */
export const harnessCards = (context: () => ToolContext): SiteCards & { readonly started: (id: string, call: OwnCall) => void; readonly left: (id: string) => void; readonly ended: (id: string, failed: boolean) => void } => {
  const running = new Map<string, { readonly command: string; readonly left: boolean; readonly turnId: string }>();
  const cards = siteCards(context, () => [...running].map(([id, { command }]) => ({ id, command })), { asking: askingAs });
  const over = (id: string): void => { running.delete(id); cards.over(id); };
  return {
    ...cards,
    over,
    started: (id, call) => {
      const { turnId } = context();
      // A call of an earlier turn that never heard its answer is over: the turn stopped first.
      for (const [was, r] of running) if (!r.left && r.turnId !== turnId) running.delete(was);
      if (call.kind === 'shell') running.set(id, { command: call.command, left: call.background === true, turnId });
    },
    left: (id) => { const r = running.get(id); if (r !== undefined) running.set(id, { ...r, left: true }); },
    ended: (id, failed) => { if (failed || running.get(id)?.left === false) over(id); },
  };
};
