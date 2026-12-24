// **A site off the list is a card of the chat's**, as a worker's is (`harness/egress-policy.ts`), asked once a site in a
// turn, and not at all where an "always for this repo" covers it. Nothing reads what passes there, so the card says a yes
// lets the command write there too: a code host reached by its address, or one of the person's own, takes a push on it.
import { siteGranted, siteTarget } from '../memory/grants.js';
import type { OwnCall } from '../providers/types.js';
import type { ToolContext } from './types.js';

/** A line's answer on a site off the list: its card. */
export type Reach = (site: { readonly host: string; readonly port: number }) => Promise<boolean>;
/** A command of the chat's that may be what reaches a site, by its call's id. */
export type Running = { readonly id: string; readonly command: string };
/** A card's wait: the commands it held, and what came of it, null while it is open. */
type Wait = { readonly site: string; readonly ids: readonly string[]; readonly from: number; end: { readonly at: number; readonly answer: string } | null };
export type SiteCards = {
  readonly reach: Reach;
  /** What a command's model is told of the cards that held it, or null: its own time limit ran meanwhile, and a site
   *  that only waited for an answer was reported as down. */
  readonly waited: (id: string) => string | null;
};

const SECOND_MS = 1000;
const ANSWERED: Readonly<Record<string, string>> = { y: 'The user said yes: if the command failed for want of that site, run it again.', n: 'The user said no to that site.' };

/** Who asks: the one command running, or each it may be, since a harness's commands share one way out. The site and the
 *  question come first: a card too long for the screen counts what is below, and that is the command's end. */
export const cardOf = (site: string, running: readonly Running[]): string => {
  const who = running.length === 0 ? 'Something the chat started, no command of its own running now,' : running.length === 1 ? 'A command the chat runs' : `One of ${String(running.length)} commands the chat runs`;
  const which = running.length === 0 ? '' : `\n${running.length === 1 ? 'The command' : 'The commands'}: ${running.map((r) => `“${r.command}”`).join('\n')}`;
  return `${who} wants to reach ${site}, a site off Briefy’s list. Briefy does not read what it sends there, so a yes lets it write there too: a push, a post, a publish. Allow it?${which}`;
};

/** `running`: the commands that may be what reaches a site now. `hold`: told of each wait on a card, for the clock that
 *  would end the command meanwhile. */
export const siteCards = (context: () => ToolContext, running: () => readonly Running[], hold: (until: Promise<unknown>) => void = () => undefined): SiteCards => {
  const said = new Map<string, Promise<string>>();
  let waits: Wait[] = [], turn = '';
  const waitsOn = (site: string, answer: Promise<string>): void => {
    const wait: Wait = { site, ids: running().map((r) => r.id), from: Date.now(), end: null };
    const ended = (given: string): void => { wait.end = { at: Date.now(), answer: given }; };
    waits.push(wait);
    hold(answer.then(ended, () => { ended(''); }));
  };
  return {
    reach: async ({ host, port }) => {
      const ctx = context(), site = siteTarget(host, port);
      if (ctx.turnId !== turn) { said.clear(); waits = []; turn = ctx.turnId; }
      if (siteGranted(ctx.store, { repo: ctx.repo, host, port })) return true;
      const answer = said.get(site) ?? ctx.ask(cardOf(site, running()), ['y', 'n']);
      said.set(site, answer);
      waitsOn(site, answer);
      return await answer === 'y';
    },
    waited: (id) => {
      const longest = new Map<string, { readonly ms: number; readonly end: Wait['end'] }>();
      for (const { site, ids, from, end } of waits) {
        const ms = (end?.at ?? Date.now()) - from;
        if (ids.includes(id) && ms >= SECOND_MS && ms > (longest.get(site)?.ms ?? 0)) longest.set(site, { ms, end });
      }
      const lines = [...longest].map(([site, { ms, end }]) => `Briefy asked the user about ${site} while this ran and held the connection for ${String(Math.round(ms / SECOND_MS))} s. A time limit the command sets itself ran meanwhile, so a timeout here does not mean the site is down. ${end === null ? 'The card is still open.' : ANSWERED[end.answer] ?? 'The card closed with no answer.'}`);
      return lines.length === 0 ? null : lines.join('\n');
    },
  };
};

/** The turn as the one command running asks in it: its card names its call, whose row then says it waits on you. None is
 *  named where it may be another's. */
const askingAs = (ctx: ToolContext, [id, ...others]: readonly string[]): ToolContext =>
  id === undefined || others.length > 0 ? ctx : { ...ctx, ask: (text, options, extra) => ctx.ask(text, options, { ...extra, callId: id }) };

/** **The cards of a harness that runs its own commands**, one way out for all of them: told as each starts and ends. One
 *  left running stays among those a site may be for, since nothing here hears it end. */
export const harnessCards = (context: () => ToolContext): SiteCards & { readonly started: (id: string, call: OwnCall) => void; readonly ended: (id: string, failed: boolean) => void } => {
  const running = new Map<string, { readonly command: string; readonly left: boolean; readonly turnId: string }>();
  return {
    ...siteCards(() => askingAs(context(), [...running.keys()]), () => [...running].map(([id, { command }]) => ({ id, command }))),
    started: (id, call) => {
      const { turnId } = context();
      // A call of an earlier turn that never heard its answer is over: the turn stopped first.
      for (const [was, r] of running) if (!r.left && r.turnId !== turnId) running.delete(was);
      if (call.kind === 'shell') running.set(id, { command: call.command, left: call.background === true, turnId });
    },
    ended: (id, failed) => { if (failed || running.get(id)?.left === false) running.delete(id); },
  };
};
