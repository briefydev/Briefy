// What a press pays with (`protocol.ts` `pays`), beside the mirror in the isolated world, one per document. A press's
// form is the platform's form owner — the form its `form=` attribute names, else the form around a form-associated
// control — and, for a press with no owner (a `role=button`, a button in a shadow root), the form it stands in, whose
// submit its script calls. A payment field goes with its own form owner; a frame never has one, nor a field in a
// shadow root, so either goes with the form it stands in, shadow roots crossed. A press submits what goes with its
// form — its frames by the numbers the frame script gave them (`content-frame.ts`), for the daemon to read — and,
// standing in no form itself, also anything no form owns, which its script collects; a press with no form submits what
// no form owns and stands in no form, as a checkout's script collects it. A form with no submit control on the page is
// sent by a press outside it, so a press standing in no form submits what goes with such a form too. Where a form shows
// a card field, the page's script may pay from any press outside every form: such a press counts too, unless the element
// itself says it opens, moves or fills something (`noPay`), or it is a link that goes somewhere.
// A frame with no number is read from here where the browser lets this document in; one it does not, and that is no
// browser extension's own page, counts as one that pays.
// The document's payment fields and iframes are walked once a snapshot, through the tree script's mark
// (`content-tree.ts`), shadow roots and all. The mirror (`content-mirror.ts`) reads each listed element's fact
// through the mark this leaves.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself — only its argument; types are erased and free.
import type { Ref } from '../src/browser/protocol.js';

/** What the mirror reads off the mark (`content-mirror.ts paidOf`): one element's fact, and whether the document
 *  holds a payment field or a frame that may. */
type PaymentMark = { readonly of: (el: Element) => Pick<Ref, 'pays' | 'form' | 'beside'>; readonly payment: () => boolean };

export const installPayment = (paymentField: string, noPay: string): void => {
  const MARK = '__briefyPayment';
  if (Reflect.has(globalThis, MARK)) return;
  const FRAME = 'iframe', BLANK = 'about:blank';
  /** The addresses of an extension's own pages: no site's, and nothing in one goes with a site's press. */
  const EXTENSION_PAGES = ['chrome-extension:', 'moz-extension:', 'safari-web-extension:'];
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
  const submits = (el: Element): boolean => (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) && (el.type === 'submit' || el.type === 'image');
  const frameNumber = (f: Element): number | null => { const n = markCall('__briefyFrame', 'holds', [f]); return typeof n === 'number' ? n : null; };

  /** Whether a document this one may read holds a payment field, in its open shadow roots and frames too. Nodes of
   *  another window are no instances of this one's classes, so the tree script's walk cannot be used. */
  const holdsField = (root: ParentNode): boolean => root.querySelector(paymentField) !== null || [...root.querySelectorAll(FRAME)].some(mayHold) || [...root.querySelectorAll('*')].some((el) => el.shadowRoot !== null && holdsField(el.shadowRoot));
  /** A frame still on its way shows an empty page first, which says nothing of the one that comes. */
  const arriving = (f: HTMLIFrameElement, page: Document): boolean => page.readyState === 'loading' || (page.URL === BLANK && (f.hasAttribute('srcdoc') || (f.src !== '' && !f.src.startsWith(BLANK))));
  /** Whether a frame no script answered for holds a payment field, or may. */
  function mayHold(f: HTMLIFrameElement): boolean {
    if (EXTENSION_PAGES.some((scheme) => f.src.startsWith(scheme))) return false;
    const page = f.contentDocument;
    return page === null || arriving(f, page) || holdsField(page);
  }

  /** The document's payment fields and iframes, walked once for the snapshot that asks: a snapshot runs in one task,
   *  so what is walked is dropped at the next microtask. */
  type Scan = { readonly fields: readonly Element[]; readonly frames: readonly HTMLIFrameElement[]; /** The frames counted as holding a payment field from here. */ readonly holding: ReadonlySet<Element>; /** The forms with a submit control a person can press. */ readonly sent: ReadonlySet<Element> };
  let kept: Scan | null = null;
  const scan = (): Scan => {
    if (kept !== null) return kept;
    const fields: Element[] = [], frames: HTMLIFrameElement[] = [], sent = new Set<Element>();
    markCall('__briefyTree', 'each', [document.body, (el: Element) => {
      if (el.matches(paymentField)) fields.push(el);
      else if (el instanceof HTMLIFrameElement) frames.push(el);
      const form = submits(el) ? formOf(el) : null;
      // A submit hidden in a form that shows is there for the Enter key: what a person presses is elsewhere.
      if (form !== null && (el.checkVisibility() || !form.checkVisibility())) sent.add(form);
    }]);
    kept = { fields, frames, holding: new Set(frames.filter((f) => frameNumber(f) === null && mayHold(f))), sent };
    queueMicrotask(() => { kept = null; });
    return kept;
  };
  const parentOf = (el: Element): Element | null => { const up = markCall('__briefyTree', 'parentOf', [el]); return up instanceof Element ? up : null; };
  const standsIn = (el: Element): HTMLFormElement | null => {
    for (let up = parentOf(el); up !== null; up = parentOf(up)) if (up instanceof HTMLFormElement) return up;
    return null;
  };

  /** A link that leaves this page, or moves to a named place in it: one that does neither is a button to its script. */
  const goesSomewhere = (el: Element): boolean => {
    const link = el.closest('a[href]:not([role="button" i])');
    if (!(link instanceof HTMLAnchorElement) || link.protocol === 'javascript:') return false;
    return link.hash !== '' || link.href.split('#')[0] !== document.URL.split('#')[0];
  };

  const of = (el: Element): Pick<Ref, 'pays' | 'form' | 'beside'> => {
    const { fields, frames, holding, sent } = scan(), around = standsIn(el), owner = formOf(el) ?? around;
    const mayPay = owner === null && !el.matches(noPay) && !goesSomewhere(el);
    const submitted = (n: Element): boolean => {
      const own = formOf(n), form = own ?? standsIn(n);
      if (around === null && form !== null && !sent.has(form)) return true;
      return own !== null ? own === owner : (around === null && owner !== null) || form === owner;
    };
    const numbersOf = (of: readonly Element[]): number[] => of.map(frameNumber).filter((n): n is number => n !== null);
    const inForm = frames.filter(submitted), others = mayPay ? frames.filter((f) => !inForm.includes(f) && f.checkVisibility()) : [];
    const pays = fields.some((n) => submitted(n) || (mayPay && n.checkVisibility())) || inForm.some((f) => holding.has(f)) || others.some((f) => frameNumber(f) === null && f.contentDocument !== null && holdsField(f.contentDocument));
    const beside = numbersOf(others);
    return { ...(pays ? { pays: true } : {}), form: numbersOf(inForm), ...(beside.length > 0 ? { beside } : {}) };
  };
  const mark: PaymentMark = { of, payment: () => { const { fields, holding } = scan(); return fields.length > 0 || holding.size > 0; } };
  Reflect.set(globalThis, MARK, mark);
};
