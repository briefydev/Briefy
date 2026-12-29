// Plan-time observation bindings and frame reads. Fresh geometry is checked against the original
// document observation; reading another snapshot never changes the caller's action basis.
import { err, ok, type Result } from '../core/result.js';
import type { RunStep } from '../drive/plan.js';
import type { Backend } from './backend.js';
import { frameOf, merged, type Snapshot } from './frames.js';
import type { Ref } from './protocol.js';

const TOP = 0;
export type Observations = Readonly<Record<string, string>>;
/** Binding belongs to the observation that justified the action, never to an intermediate geometry read. */
const refsIn = (step: RunStep): readonly string[] => [
  ...('ref' in step && step.ref !== undefined ? [step.ref] : []),
  ...(step.step === 'pointer' ? step.path.flatMap((point) => point.ref === undefined ? [] : [point.ref]) : []),
  ...(step.step === 'drag' && step.to.ref !== undefined ? [step.to.ref] : []),
];
export const observationsOf = (refs: readonly Ref[], steps: readonly RunStep[]): Observations => {
  if (!refs.some((ref) => ref.observation !== undefined)) return {};
  const known = new Map(refs.map((ref) => [ref.ref, ref.observation]));
  return Object.fromEntries(steps.flatMap(refsIn).map((ref) => [ref, known.get(ref) ?? 'unobserved']));
};
/** A press on a control read as one that pays goes to the page declared so, whatever its plan declared. */
export const payingSaid = (refs: readonly Ref[], steps: readonly RunStep[]): readonly RunStep[] => {
  const paying = new Set(refs.filter((r) => r.pays === true).map((r) => r.ref));
  return steps.map((s) => (s.step === 'click' && s.ref !== undefined && paying.has(s.ref) ? { ...s, does: 'pays' as const } : s));
};
export const inFrame = (observations: Observations, frame: number): { readonly observations?: Record<string, string> } => {
  const kept = Object.fromEntries(Object.entries(observations).filter(([ref]) => frameOf(ref) === frame));
  return Object.keys(kept).length === 0 ? {} : { observations: kept };
};
const forRef = (observations: Observations, ref: string): Observations => {
  const observation = observations[ref];
  return observation === undefined ? {} : { [ref]: observation };
};

/** Reads share the tab's current identity; each call carries its own immutable bindings. */
export const observationsOn = (link: Pick<Backend, 'ask'>, tabId: () => number): {
  readonly snapshot: (observations?: Observations, frame?: number) => Promise<Result<Snapshot, string>>;
  readonly withFrames: (snapshot: Snapshot, observations?: Observations, seen?: ReadonlySet<number>) => Promise<Result<Snapshot, string>>;
  readonly treeFor: (ref: string, observations: Observations) => Promise<Result<Snapshot, string>>;
} => {
  /** The tab's tree read now, the top document's: one call on the wire. */
  const snapshot = async (observations: Observations = {}, frame: number = TOP): Promise<Result<Snapshot, string>> => {
    const snap = await link.ask({ type: 'snapshot', tabId: tabId(), filter: 'interactive', ...(frame === TOP ? {} : { frame }), ...inFrame(observations, frame) });
    if (!snap.ok) return snap;
    return snap.value.of === 'snapshot' ? ok(snap.value) : err(snap.value.of === 'error' ? `browser: ${snap.value.text}` : 'browser: the wrong answer came back');
  };
  /** A document's tree with its frames' under their iframes' lines (T38), each frame asked by its number and
   *  walked the same way; a frame that answers nothing — none there, or one the scripts cannot go into — is
   *  null, and its iframe says `(closed)`. A document with no iframe is its own tree, nothing asked. */
  const childTree = async (frame: number, observations: Observations, seen: ReadonlySet<number>): Promise<Result<Snapshot | null, string>> => {
    const child = await snapshot(observations, frame);
    if (child.ok) return withFrames(child.value, observations, new Set([...seen, frame]));
    return inFrame(observations, frame).observations === undefined ? ok(null) : child;
  };
  const withFrames = async (snap: Snapshot, observations: Observations = {}, seen: ReadonlySet<number> = new Set([TOP])): Promise<Result<Snapshot, string>> => {
    const under = new Map<number, Snapshot | null>();
    // A frame a press goes with is asked too where the tree lists no row for it: hidden, it is judged by what it holds.
    const numbers = new Set(snap.refs.flatMap((r) => [...(r.role === 'iframe' && r.holds !== undefined ? [r.holds] : []), ...(r.form ?? [])]));
    for (const n of numbers) {
      // A frame is walked once: a backend that answered a frame with its parent's tree would loop for ever.
      if (seen.has(n)) continue;
      const child = await childTree(n, observations, seen);
      if (!child.ok) return child;
      under.set(n, child.value);
    }
    // A press whose form holds a frame is read against that frame, even one the tree cut before its iframe's row.
    return ok(under.size === 0 && !snap.refs.some((r) => r.role === 'iframe' || (r.form?.length ?? 0) > 0) ? snap : merged(snap, under));
  };
  /** Geometry may be fresh; the one target's semantic basis stays the original observation. */
  const treeFor = async (ref: string, observations: Observations): Promise<Result<Snapshot, string>> => {
    const selected = forRef(observations, ref);
    const snap = await snapshot(selected);
    return snap.ok ? withFrames(snap.value, selected) : snap;
  };
  return { snapshot, withFrames, treeFor };
};
