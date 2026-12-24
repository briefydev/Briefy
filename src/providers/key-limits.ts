// A vendor's refused API spend limit, shared by every role on that key. Only reset times are kept, never errors or keys.
import type { KeySpec } from './keys.js';
import { API_USAGE_LIMIT } from '../core/meter.js';
import { planHeard } from './plan-limits.js';

type Saved = Readonly<Record<string, number | null>>;
type Hit = { readonly spec: KeySpec; readonly resetsAt: number | null };
type KeyLimits = {
  readonly bind: (next: Saved, persist?: (saved: Saved) => void) => void;
  readonly get: (id: string, now?: number) => Hit | null;
  readonly record: (id: string, message: string, now?: number) => Hit | null;
  readonly said: (hit: Hit) => string;
  readonly accept: (id: string, resetsAt: number | null, status: string) => void;
};
const belongs = (spec: KeySpec, id: string): boolean => id === spec.worker || id === spec.cli || id.startsWith(`${spec.family}:`);
const resetIn = (message: string, now: number): number | null => {
  const date = /regain access on (\d{4}-\d{2}-\d{2})/iu.exec(message)?.[1];
  if (date === undefined) return null;
  const at = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(at) && at > now && new Date(at).toISOString().startsWith(date) ? at : null;
};
const notify = (hit: Hit, status: 'rejected' | 'allowed'): void => {
  for (const adapter of [hit.spec.worker, hit.spec.cli].filter((id) => id !== undefined)) planHeard({ adapter, status, utilization: null, resetsAt: hit.resetsAt, window: API_USAGE_LIMIT });
};

export const createKeyLimits = (specs: readonly KeySpec[]): KeyLimits => {
  const held = new Map<string, number | null>();
  let keep: (saved: Saved) => void = () => undefined;
  const saved = (): Saved => Object.fromEntries(held);
  const bind = (next: Saved, persist?: (s: Saved) => void): void => {
    // Hydrating a ring is not the provider reopening its limit. An allowed event here made the daemon's
    // existing subscriber persist an empty hold over the state being restored.
    held.clear();
    keep = persist ?? (() => undefined);
    for (const spec of specs) if (Object.hasOwn(next, spec.vendor)) held.set(spec.vendor, next[spec.vendor] ?? null);
  };
  const get = (id: string, now = Date.now()): Hit | null => {
    const spec = specs.find((s) => belongs(s, id));
    if (spec === undefined || !held.has(spec.vendor)) return null;
    const resetsAt = held.get(spec.vendor) ?? null;
    if (resetsAt !== null && resetsAt <= now) {
      held.delete(spec.vendor);
      keep(saved());
      notify({ spec, resetsAt }, 'allowed');
      return null;
    }
    return { spec, resetsAt };
  };
  // A refusal reaches the same metadata hold on the daemon's existing quota bus.
  const accept = (id: string, resetsAt: number | null, status: string): void => {
    const spec = specs.find((s) => s.limit !== undefined && belongs(s, id));
    if (spec === undefined) return;
    if (status === 'allowed') held.delete(spec.vendor);
    else held.set(spec.vendor, resetsAt);
    keep(saved());
  };
  const record = (id: string, message: string, now = Date.now()): Hit | null => {
    const spec = specs.find((s) => belongs(s, id) && s.limit?.words.test(message) === true);
    if (spec === undefined) return null;
    const resetsAt = resetIn(message, now);
    const same = held.has(spec.vendor) && held.get(spec.vendor) === resetsAt;
    held.set(spec.vendor, resetsAt);
    const hit = { spec, resetsAt };
    if (!same) { keep(saved()); notify(hit, 'rejected'); }
    return hit;
  };
  const said = (hit: Hit): string => `${hit.spec.name}: API spend limit reached${hit.resetsAt === null ? '' : ` — access resumes ${new Date(hit.resetsAt).toISOString().split('T')[0] ?? ''} UTC`}. Requests on this key are paused. Review ${hit.spec.limit?.where ?? 'your provider’s billing page'}.`;
  return { bind, get, record, said, accept };
};
