// **The network, as a worker's vendor sees it** (the owner, 2026-09-25: "it should work automatically when internet
// is back"). A call that met no answer says so as data (`core/fault.ts Cause`); here the vendor's own API is asked
// whether it answers again: any HTTP answer at all is a network that works, whatever the status.
import { tryCatch } from '../core/result.js';

/** The API an adapter or a front talks to, by its id's family; one of the owner's own endpoints is asked through the
 *  first. Any HTTP answer at all is a network that works. */
const HOSTS: readonly (readonly [RegExp, string])[] = [
  [/^codex/u, 'https://chatgpt.com'],
  [/openai/u, 'https://api.openai.com'],
];
const DEFAULT_HOST = 'https://api.anthropic.com';
const ASK_MS = 5_000;

const ITS_OWN_FAULT = 500;
/** `id`: an adapter's or a front's, or the address of a git host — which is down too while it answers that it is. */
export const reachable = async (id: string): Promise<boolean> => {
  const host = URL.canParse(id);
  const url = host ? id : HOSTS.find(([family]) => family.test(id))?.[1] ?? DEFAULT_HOST;
  const r = await tryCatch(() => fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(ASK_MS) }));
  return r.ok && (!host || r.value.status < ITS_OWN_FAULT);
};
