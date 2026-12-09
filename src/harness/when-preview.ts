// **A when-rule's card** (task row 87): the line you typed, tried on your own past before it acts, and then yours to
// say how it acts. The rule is kept before the card goes up — its ack said what it does — so the card asks only what you
// alone can answer: may briefy read your agents' own session files to try it (this once, or always), and should the rule
// put its words in the agent's prompt for your Enter, send them itself, or go.
//
// **The counts are a preview, never a gate** (`shadow.ts`, the owner's "a gate nothing can ever open is not a gate"):
// every choice stands open whatever they say. They are there because a rule acts unseen, and your own history says how
// often an unseen act would have been wrong: after an agent asked or offered something, "go ahead" was your next line 7%
// of the time; after an API error, "continue" was, 50% (the owner's sessions, Jul 11 – Oct 7 2026).
import { GRANT } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { localDate } from '../core/time.js';
import type { Curator } from '../memory/curator.js';
import { EVERY_REPO } from '../memory/grants.js';
import type { Store } from '../memory/store.js';
import { memoryRef } from '../memory/rules.js';
import { momentSaid, whenOf, type When } from '../memory/when.js';
import { roomAdapterOf, roomWordOf, type AdapterId } from '../workers/adapter.js';
import { firingClis } from '../workers/index.js';
import { pastHomes, pastTurns, type PastTurn } from '../workers/past-turns.js';
import type { Asker } from './ask.js';
import { sendsGrant, WHEN_TOOL } from './room-when.js';

export type Past = { readonly turns: readonly PastTurn[]; readonly read: readonly AdapterId[] };

export type PreviewDeps = {
  readonly bus: Pick<EventBus, 'subscribe'>;
  readonly asker: Pick<Asker, 'ask'>;
  readonly store: Pick<Store, 'grant' | 'matchGrant'>;
  readonly curator: Pick<Curator, 'forget'>;
  /** Your turns since a moment, from your own homes and the rooms Briefy ran (`past-turns.ts`). */
  readonly past?: (since: number) => Promise<Past>;
};

const PAST_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const PERCENT = 100;

/** The leave to read your past sessions, as a grant: listed and revoked in /memory with the rest. */
const LOOK = { repo: EVERY_REPO, tool: WHEN_TOOL, target: 'reads your past sessions' } as const;

const TRY = 'try it';
const ALWAYS = 'always try';
const SKIP = 'not now';
const DRAFT = 'draft it, I send';
const SEND = 'send it for me';
const DROP = 'drop it';
const KEEP = 'keep it';

const ownPast = async (since: number): Promise<Past> => pastTurns(await pastHomes(process.env, paths.home), since);

const ENDS = new Set(['.', '!', '?', '…']);

/** Words as a comparison reads them: case, spacing and the marks a line ends on set aside. */
const sameWords = (a: string): string => {
  let s = a.toLowerCase().replace(/\s+/gu, ' ').trim();
  while (ENDS.has(s.at(-1) ?? '')) s = s.slice(0, -1).trimEnd();
  return s;
};

/** Your turns the rule would have fired at, and how many of them you answered with its words yourself. */
export const tried = (w: When, turns: readonly PastTurn[]): { readonly fired: number; readonly same: number } => {
  const at = turns.filter((t) => t.how === w.moment && (w.who === '' || roomAdapterOf(w.who) === t.cli));
  return { fired: at.length, same: at.filter((t) => sameWords(t.next) === sameWords(w.words)).length };
};

/** What the past says of rule `#id`, in the card's words. */
export const pastLines = (id: number, w: When, past: Past, span: { readonly since: number; readonly now: number }): string => {
  // A rule for one agent is tried on that agent's sessions alone, and says only its name.
  const read = w.who === '' ? past.read : past.read.filter((cli) => cli === roomAdapterOf(w.who));
  if (read.length === 0) return `${memoryRef(id)}: none of ${w.who === '' ? 'your agents’' : `${w.who}’s`} sessions on this machine to try it on`;
  const t = tried(w, past.turns);
  const where = `${read.map(roomWordOf).join(', ')} · ${localDate(span.since)} – ${localDate(span.now)}`;
  if (t.fired === 0) return `${memoryRef(id)} would not have fired once in your past · ${where}`;
  return `${memoryRef(id)} tried on your past · ${where}\nit would have fired ${String(t.fired)}× · you typed “${w.words}” ${String(t.same)}× of them (${String(Math.round((t.same * PERCENT) / t.fired))}%)`;
};

/** Whether briefy may read your past sessions now: always, from an earlier card, or on this card's answer. */
const mayLook = async (o: PreviewDeps, id: number): Promise<boolean> => {
  const now = Date.now();
  const always = o.store.matchGrant({ ...LOOK, now });
  if (always.ok && always.value !== null) return true;
  const text = `try ${memoryRef(id)} on your past first? briefy reads your agents’ own session files on this machine — the ones you typed in, the last ${String(PAST_DAYS)} days — and counts. nothing is kept, nothing leaves it.`;
  const outcomes = { [TRY]: `read this once — ${memoryRef(id)}’s card says what it would have done`, [ALWAYS]: 'read for every when-rule you write — revoke it in /memory', [SKIP]: 'nothing is read' };
  const answer = await o.asker.ask(text, [TRY, ALWAYS, SKIP], { outcomes });
  if (answer === ALWAYS) o.store.grant({ ...LOOK, createdAt: now, expiresAt: now + GRANT.ttlMs, source: `when ${memoryRef(id)}` });
  return answer === TRY || answer === ALWAYS;
};

/** Where a rule for every agent can fire, in the shorter of the two ways to say it — '' where it fires in every one. */
export const firesIn = (o: { readonly can: readonly AdapterId[]; readonly cannot: readonly AdapterId[] }): string => {
  if (o.cannot.length === 0) return '';
  return o.can.length <= o.cannot.length ? `it can fire only in ${o.can.map(roomWordOf).join(', ')}` : `it fires in every agent but ${o.cannot.map(roomWordOf).join(', ')}`;
};

/** How the rule acts from now on, on your word: drafted (as kept), sent by briefy, or gone. */
const chosen = async (o: PreviewDeps, id: number, w: When, said: string): Promise<void> => {
  const n = memoryRef(id);
  const where = w.who === '' ? firesIn(firingClis(w.moment)) : '';
  const outcomes = { [DRAFT]: `when ${momentSaid(w)}, “${w.words}” waits in its prompt — your Enter sends it`, [SEND]: `briefy sends “${w.words}” itself, once after each prompt of yours — revoke it in /memory`, [DROP]: `${n} is forgotten` };
  const answer = await o.asker.ask([said, where, `how should ${n} act?`].filter((line) => line !== '').join('\n'), [DRAFT, SEND, DROP], { outcomes });
  const now = Date.now();
  if (answer === SEND) o.store.grant({ ...sendsGrant(id), createdAt: now, expiresAt: now + GRANT.ttlMs, source: `when ${n}` });
  else if (answer === DROP) o.curator.forget(id);
};

/** Why a rule naming one agent can never fire, or null where it can: no room opens on it, or its hooks never say the
 *  moment (`firingClis`, each CLI's own door). */
const neverFires = (w: When): string | null => {
  if (w.who === '') return null;
  const cli = roomAdapterOf(w.who);
  if (cli === null) return `no agent here is called “${w.who}”`;
  return firingClis(w.moment).can.includes(cli) ? null : `${w.who}’s own hooks never say its turn ${w.moment === 'failed' ? 'failed on an API error' : 'ended'}`;
};

/** A rule that can never fire: said, with the way out. */
const firesNever = async (o: PreviewDeps, id: number, why: string): Promise<void> => {
  const answer = await o.asker.ask(`${memoryRef(id)} would never fire: ${why}`, [DROP, KEEP], { outcomes: { [DROP]: `${memoryRef(id)} is forgotten`, [KEEP]: `${memoryRef(id)} stays, and never fires` } });
  if (answer === DROP) o.curator.forget(id);
};

const preview = async (o: PreviewDeps, id: number, w: When): Promise<void> => {
  const never = neverFires(w);
  if (never !== null) return firesNever(o, id, never);
  const now = Date.now();
  const since = now - PAST_DAYS * MS_PER_DAY;
  const said = (await mayLook(o, id)) ? pastLines(id, w, await (o.past ?? ownPast)(since), { since, now }) : `${memoryRef(id)} is kept, not tried on your past`;
  return chosen(o, id, w, said);
};

/** A when-rule you typed — a write from a turn of yours, never one `^Z` put back — gets its card. */
export const createWhenPreview = (o: PreviewDeps): { readonly stop: () => void } => ({
  stop: o.bus.subscribe((e) => {
    if (e.type !== 'memory.written' || e.back || !e.source.startsWith('turn:')) return;
    const w = whenOf(e.text);
    if (w !== null) void preview(o, e.id, w);
  }),
});
