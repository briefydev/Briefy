// **The network, as a worker's vendor sees it** (the owner, 2026-09-25: "it should work automatically when internet
// is back"). A DNS outage at 22:41 ended three running workers with `API Error: Can't reach the API server … (ENOTFOUND)`:
// each task failed, its goal closed "5 done, 2 failed", and nothing came back when the network did — every one of
// them waited on a `/resume` by hand. The words that mean "no network" are read here, and the vendor's own API is
// asked whether it answers: any HTTP answer at all is a network that works, whatever the status.
import { tryCatch } from '../core/result.js';
import { spentPlanIn } from '../providers/keys.js';

/** What a vendor, the runtime, git or `gh` says when the request never got an answer — the network, not the API. */
const OFFLINE = /can['’]t reach the api|can['’]t connect to the api|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|waiting for network|failed to lookup address|stream disconnected|connection error|fetch failed|error connecting to|could not resolve host|failed to connect to|connection timed out|network is unreachable|temporary failure in name resolution/iu;

/** …never a plan's usage spent, though Codex says it as `stream disconnected before completion: …` (S206). */
export const offline = (error: string): boolean => OFFLINE.test(error) && spentPlanIn(error) === undefined;

/** The API an adapter or a front talks to, by its id's family; one of the owner's own endpoints is asked through the
 *  first. Any HTTP answer at all is a network that works. */
const HOSTS: readonly (readonly [RegExp, string])[] = [
  [/^github$/u, 'https://api.github.com'],
  [/^codex/u, 'https://chatgpt.com'],
  [/openai/u, 'https://api.openai.com'],
];
const DEFAULT_HOST = 'https://api.anthropic.com';
const ASK_MS = 5_000;

export const reachable = async (id: string): Promise<boolean> => {
  const url = HOSTS.find(([family]) => family.test(id))?.[1] ?? DEFAULT_HOST;
  const r = await tryCatch(() => fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(ASK_MS) }));
  return r.ok;
};
