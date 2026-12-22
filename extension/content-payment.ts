// What a press pays with (`protocol.ts` `pays`), beside the mirror in the isolated world, one per document. A press's
// form is the platform's form owner — the form its `form=` attribute names, else the form around a form-associated
// control. A payment field goes with its own form owner; a frame never has one, nor a field in a shadow root, so either
// goes with the form it stands in, shadow roots crossed. A press with an owner submits what goes with that form — its
// frames by the numbers the frame script gave them (`content-frame.ts`), for the daemon to read — and, standing in no
// form itself, also anything no form owns, which its script collects; a press with no owner submits the whole page. The
// document's payment fields and iframes are walked once a snapshot, through the tree script's mark
// (`content-tree.ts`), shadow roots and all. The mirror (`content-mirror.ts`) reads each listed element's fact
// through the mark this leaves.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself — only its argument; types are erased and free.
import type { Ref } from '../src/browser/protocol.js';

/** What the mirror reads off the mark (`content-mirror.ts paidOf`): one element's fact, and whether the document
 *  holds a payment field. */
type PaymentMark = { readonly of: (el: Element) => Pick<Ref, 'pays' | 'form'>; readonly payment: () => boolean };

export const installPayment = (paymentField: string): void => {
  const MARK = '__briefyPayment';
  if (Reflect.has(globalThis, MARK)) return;
  const FRAME = 'iframe';
  /** One of another script's marks called, its answer read as unknown. */
  const markCall = (name: string, key: string, args: readonly unknown[]): unknown => {
    const m: unknown = Reflect.get(globalThis, name);
    const fn: unknown = typeof m === 'object' && m !== null ? Reflect.get(m, key) : undefined;
    return typeof fn === 'function' ? Reflect.apply(fn, m, args) : undefined;
  };
  const formOf = (el: Element): HTMLFormElement | null => {
    const owner: unknown = 'form' in el ? el.form : null;
    return owner instanceof HTMLFormElement ? owner : null;
  };

  /** The document's payment fields and iframes, walked once for the snapshot that asks: a snapshot runs in one task,
   *  so what is walked is dropped at the next microtask. */
  type Scan = { readonly fields: readonly Element[]; readonly frames: readonly Element[] };
  let kept: Scan | null = null;
  const scan = (): Scan => {
    if (kept !== null) return kept;
    const fields: Element[] = [], frames: Element[] = [];
    markCall('__briefyTree', 'each', [document.body, (el: Element) => { if (el.matches(paymentField)) fields.push(el); else if (el.matches(FRAME)) frames.push(el); }]);
    kept = { fields, frames };
    queueMicrotask(() => { kept = null; });
    return kept;
  };
  const parentOf = (el: Element): Element | null => { const up = markCall('__briefyTree', 'parentOf', [el]); return up instanceof Element ? up : null; };
  const standsIn = (el: Element): HTMLFormElement | null => {
    for (let up = parentOf(el); up !== null; up = parentOf(up)) if (up instanceof HTMLFormElement) return up;
    return null;
  };
  const frameNumber = (f: Element): readonly number[] => { const n = markCall('__briefyFrame', 'holds', [f]); return typeof n === 'number' ? [n] : []; };

  const of = (el: Element): Pick<Ref, 'pays' | 'form'> => {
    const { fields, frames } = scan(), owner = formOf(el);
    if (owner === null) return fields.length > 0 ? { pays: true } : {};
    const loose = standsIn(el) === null;
    const submitted = (n: Element): boolean => { const own = formOf(n); return own === owner || (own === null && (loose || standsIn(n) === owner)); };
    return { ...(fields.some(submitted) ? { pays: true } : {}), form: frames.filter(submitted).flatMap(frameNumber) };
  };
  const mark: PaymentMark = { of, payment: () => scan().fields.length > 0 };
  Reflect.set(globalThis, MARK, mark);
};
