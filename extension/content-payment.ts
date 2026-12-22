// What a press pays with (`protocol.ts` `pays`), beside the mirror in the isolated world, one per document. An
// element's form owner is the platform's — the form its `form=` attribute names, else the form around a
// form-associated control — never the form it happens to stand in. A press with an owner submits the payment fields
// that form owns, wherever they stand, and the frames inside it, by the numbers the frame script gave them
// (`content-frame.ts`), for the daemon to read; a press with none submits the whole page. The document's payment
// fields and iframes are walked once a snapshot, through the tree script's mark (`content-tree.ts`), shadow roots
// and all. The mirror (`content-mirror.ts`) reads each listed element's fact through the mark this leaves.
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
  const framesIn = (owner: HTMLFormElement, frames: readonly Element[]): readonly number[] => frames
    .filter((f) => markCall('__briefyTree', 'holds', [owner, f]) === true)
    .flatMap((f) => { const n = markCall('__briefyFrame', 'holds', [f]); return typeof n === 'number' ? [n] : []; });

  const of = (el: Element): Pick<Ref, 'pays' | 'form'> => {
    const { fields, frames } = scan(), owner = formOf(el);
    if (owner === null) return fields.length > 0 ? { pays: true } : {};
    return { ...(fields.some((f) => formOf(f) === owner) ? { pays: true } : {}), form: [...framesIn(owner, frames)] };
  };
  const mark: PaymentMark = { of, payment: () => scan().fields.length > 0 };
  Reflect.set(globalThis, MARK, mark);
};
