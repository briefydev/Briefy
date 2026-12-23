// The vendor's own web search, on the key the chat already runs on. It bills by the search, beside the tokens, so a turn
// has an allowance: the searches it may make, never more than the day's money pays for (`harness/front-session.ts`).
import { FRONT } from '../core/budgets.js';
import type { Provider, ReplayBlock } from './types.js';

/** What one search bills on both vendors' keys, beside the tokens it brings in: $10 a thousand. */
const SEARCH_USD = 0.01;
export const searchUsd = (searches: number | undefined): number => (searches ?? 0) * SEARCH_USD;

/** One turn's searches. `most`: how many it may make; `used`: those its answered requests made; `made`: those the request
 *  under way has made so far. `sent`: the limit the vendor was last given. `off`: this account's key may not search. */
export type SearchAllowance = { readonly most: number; used: number; made: number; sent: number | null; off: boolean };

/** Why a turn may make none, for the model: '' where it may. */
const NO_MONEY = 'Web search is off for this turn: the day’s money is spent, and a search bills. The user raises it with /budget day <usd>.';
const SWITCHED_OFF = 'Web search is off: this API account does not allow it. Its owner can switch it on in the vendor’s console.';
/** …and on a connection that has no search of its own, said once with the model's instructions. */
export const NO_SEARCH = 'You have no web search on this connection. The shell can fetch a page whose address you know.';

/** A turn's allowance: the day's dollars left pay for it. `last`: the turn's before, which knows an account that may not. */
const allowanceFor = (left: number, last?: SearchAllowance): SearchAllowance => {
  const off = last?.off ?? false;
  return { most: off ? 0 : Math.max(0, Math.min(FRONT.searchesPerTurn, Math.floor(left / SEARCH_USD))), used: 0, made: 0, sent: null, off };
};
/** A turn's line with `note` in front of it, where there is one. */
export const toldFirst = (note: string, { content, input }: { readonly content: string | undefined; readonly input: string }): { readonly content?: string } =>
  (note === '' ? (content === undefined ? {} : { content }) : { content: `${note}\n\n${content ?? input}` });
export const searchOf = (search: SearchAllowance | undefined): { readonly search?: SearchAllowance } => (search === undefined ? {} : { search });
/** The same limit once more, for a closing thread's last request: its tools the same bytes, so it is read from the cache. */
export const sameAgain = (a: SearchAllowance | undefined): SearchAllowance | undefined => (a === undefined ? undefined : { most: a.sent ?? 0, used: 0, made: 0, sent: null, off: a.off });
const whyNone = (a: SearchAllowance): string => (a.off ? SWITCHED_OFF : a.most === 0 ? NO_MONEY : '');
/** **A turn opens with its searches**, `left` the day's dollars not yet spent; and what its model is told where its
 *  connection could search and this turn may not, '' otherwise. */
export const searchOpens = (s: { search?: SearchAllowance; readonly provider: Pick<Provider, 'searches'> }, left: number): string => {
  s.search = allowanceFor(left, s.search);
  return s.provider.searches === true ? whyNone(s.search) : '';
};

/** What is left to make, and so what a call may bill before it is sent. */
export const searchesLeft = (a: SearchAllowance | undefined): number => (a === undefined || a.off ? 0 : Math.max(0, a.most - a.used));

/** The limit the next request gives the vendor, or null for no search at all. The vendor counts a turn's searches over its
 *  requests itself while each only answers its calls (`at.goesOn`), and begins again at anything else said: only then is it
 *  given what is left. The tools are the first bytes of the request, so a limit kept the same keeps the cache. */
export const limitOf = (a: SearchAllowance, at: { readonly goesOn: boolean }): number | null => {
  if (a.off) return null;
  if (at.goesOn && a.sent !== null) return a.sent;
  const left = searchesLeft(a);
  return left === 0 ? null : left;
};

type Call = Extract<ReplayBlock, { type: 'server_tool_use' }>;
type Found = Extract<ReplayBlock, { type: 'web_search_tool_result' }>;
const isCall = (b: ReplayBlock): b is Call => b.type === 'server_tool_use';
const isFound = (b: ReplayBlock): b is Found => b.type === 'web_search_tool_result';
/** The searches an answer asked for that it did not hold the results of. */
export const waiting = (answer: readonly ReplayBlock[]): readonly string[] => {
  const found = new Set(answer.filter(isFound).map((b) => b.tool_use_id));
  return answer.filter(isCall).map((b) => b.id).filter((id) => !found.has(id));
};
export const foundIn = (answer: readonly ReplayBlock[]): readonly string[] => answer.filter(isFound).map((b) => b.tool_use_id);

/** A page an answer cites. */
export type Source = { readonly url: string };
const hostOf = (url: string): string | null => {
  const at = URL.canParse(url) ? new URL(url) : null;
  return at === null || (at.protocol !== 'https:' && at.protocol !== 'http:') ? null : at.hostname.replace(/^www\./u, '');
};
/** **The pages a passage cites, as links after it**: each once, named by its site; none where the passage before it cited
 *  the same. An address that would end its own link early is written escaped. */
export const linksOf = (cited: readonly Source[], before: readonly string[]): { readonly text: string; readonly urls: readonly string[] } => {
  const urls = [...new Set(cited.map((c) => c.url))].filter((url) => hostOf(url) !== null);
  if (urls.length === 0 || urls.every((url) => before.includes(url))) return { text: '', urls: urls.length === 0 ? before : urls };
  const links = urls.map((url) => `[${hostOf(url) ?? url}](${url.replaceAll('(', '%28').replaceAll(')', '%29').replace(/\s/gu, '%20')})`);
  return { text: ` (${links.join(', ')})`, urls };
};
