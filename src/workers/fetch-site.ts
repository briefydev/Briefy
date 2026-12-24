// **A fetch, asked as the jail's proxy asks** (plan S1, the Rule of Two). A worker always holds the checkout — private
// data — and a page it fetches is untrusted input; the URL it names is a way out, since its path and query carry
// whatever the worker writes into them. On a route whose agent's own calls leave outside the egress proxy (the
// Claude Code CLI, `egress: 'commands'`), the CLI's web fetch was allowed as a read and reached any host without a
// card. Here it meets the same policy the proxy asks (`harness/egress-policy.ts`): the list, a grant for this repo,
// or a card — one decision per site, and a no holds for that worker.
import { isLoopback } from '../core/hosts.js';
import type { EgressPolicy } from './egress.js';

/** The CLI's own web fetch tool, by name (SDK `WebFetchInput`: `url`, `prompt`). */
const FETCH_TOOL = 'WebFetch';
const HTTPS = 443;

/** Where a fetch goes: the host, and the port where it is not https's own; null for no URL or this machine. */
const destinationOf = (input: unknown): { readonly host: string; readonly port?: number } | null => {
  const url: unknown = typeof input === 'object' && input !== null ? Reflect.get(input, 'url') : undefined;
  if (typeof url !== 'string') return null;
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed === null || isLoopback(parsed.hostname)) return null;
  const host = parsed.hostname.replace(/^\[|\]$/gu, '');
  // The CLI fetches a plain http URL over https (its tool description: "HTTP URLs will be automatically upgraded").
  const port = parsed.port === '' ? HTTPS : Number(parsed.port);
  return port === HTTPS ? { host } : { host, port };
};

/** Null when the call is no fetch, or its host is allowed; else the refusal the worker is told. */
export const fetchRefusal = async (o: { readonly allowHost?: EgressPolicy; readonly workerId?: string }, tool: string, input: unknown): Promise<string | null> => {
  if (tool !== FETCH_TOOL || o.allowHost === undefined || o.workerId === undefined) return null;
  const to = destinationOf(input);
  if (to === null) return null;
  const may = await o.allowHost({ ...to, workerId: o.workerId });
  if (may === true) return null;
  const off = `${to.host} is not reachable from this worker: not on the list, not allowed for this repo`;
  return may === null ? `${off}, and nobody answered its card. That is no refusal: go on without it, and a later call that wants it asks again` : `${off}, and refused on its card`;
};
