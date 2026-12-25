// A phone reaches every project its Mac lists (phone live run, 2026-10-01). After a restart the daemon attaches a
// project only when a desk walks into it (A8), so a phone's call to any other met "no repo attached" and the owner
// could give it no work from the phone. A phone's call naming a project `repos.list` shows attaches it first, as a
// desk walking in would; a path the Mac does not list is never attached from a phone.
import { err, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { RepoSummary } from './repo-rows.js';
import type { Route } from './serve.js';
import { CUT_OFF } from '../core/cut-off.js';

export type PhoneAttach = {
  /** The projects this Mac lists (`repos.list`). */
  readonly rows: () => Result<readonly RepoSummary[], string>;
  /** Attaches one, as a desk walking into it does; one already attached comes back as it is. */
  readonly attach: (repo: string) => Promise<Result<unknown, string>>;
};

/** The daemon's router, for a phone: a listed project not attached now is attached before the call runs there. */
export const phoneAttaches = (route: Route, o: PhoneAttach): Route => (method, params) => {
  const wanted = isObject(params) && typeof params['repo'] === 'string' ? params['repo'] : '';
  const rows = o.rows();
  const resting = wanted !== '' && rows.ok && rows.value.some((r) => r.repo === wanted && !r.attached);
  if (!resting) return route(method, params);
  return async (p, ...caller) => {
    const woke = await o.attach(wanted);
    if (!woke.ok) return woke;
    if (caller[0]?.aborted === true) return err(CUT_OFF);
    const handler = route(method, p);
    return handler === null ? err(`unknown method: ${method}`) : handler(p, ...caller);
  };
};
