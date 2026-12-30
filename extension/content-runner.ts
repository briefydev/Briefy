// The runner (T5, D5 "human-fast = ship the plan"): a step program executed in the page, with no round trip per
// click. Each step names its element by the ref the snapshot gave it — or by role and name, for a page the
// planner had not seen when it wrote the step — and does one thing: click, type, press a key, scroll, choose an
// option; or waits on a signal — a route, the page idle or quiet, a selector, a text — never on time alone; or
// expects a fact and fails when it does not hold. The program stops at the first failure and answers how many
// steps were done, why it stopped, and every fact the page pushed meanwhile. A click lands only where a person's
// could (T37): an element under a banner or a modal is not pressed, and the step fails naming the cover. A ref
// is acted on only while it still means what it did when it was read (T46): the mirror keeps each listed
// element's guard, and a click, a select or a type on a ref whose guard moved since — its name, its state, the
// words of its row — stops the batch naming the field, and presses nothing. It runs in the isolated world beside
// the mirror, whose mark answers an element by ref or by name — through open shadow roots since T39, so a web
// component's field is pressed and typed into like any other; the events are `composed` already — says what
// is over one and what of one changed, the typing script, whose mark types into the element the runner found
// and presses a key (T41 moved it out, R6), the settle script (T45), whose mark says when the page has answered
// an act, and the tree script (T39), whose mark reads the page's words with the shadow roots' among them, so a
// `text` expected or waited for is found where a person sees it; and hears the facts script's facts on the
// window. A `hover` (T41) puts the pointer over an element for a menu or a tip that opens on it; a page that
// ignores a script's pointer gets the real one by the rule a click does.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): Chrome serialises the body
// and runs it in the page, so it reaches nothing outside itself — only its arguments; types are erased and free.
import type { Guard } from './content-guards.js';
import type { Answer, Fact, Step } from '../src/browser/protocol.js';
import type { Call, Found, Mirror, Named, Settle, Typing } from './content-runner-types.js';

/** `trust` (T6 row 3): how long a failing program waits before it calls a click ignored, and whether this site
 *  is one that refused a script's click before — then the first click asks for a real press outright. */
export const installRunner = (waitMs: number, trust: { readonly ms: number; readonly real: boolean }): void => {
  const MARK = '__briefyRunner';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  const MIRROR = '__briefyMirror', SETTLE = '__briefySettle', TYPING = '__briefyTyping', TREE = '__briefyTree';
  /** Presses whose own control must still be there: another in its place is for a new plan to choose. */
  const HALF = 2, OPTION_MS = 2000, KEPT = new Set(['pays', 'removes']);
  /** The pointer over an element, as a page hears it (T41): over and enter, then a move at its centre. */
  const HOVER = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'];
  /** The mark the facts script leaves on the document when a native box is called (T40): read and cleared
   *  after every step, and the step it was set during ends the program — the batch's settle point. */
  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]', BOX = 'data-briefy-box';


  const facts: Fact[] = [];
  const listeners = new Set<(f: Fact) => void>();
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  /** What the facts script posts is ours; the daemon parses it with the contract. */
  const isFact = (v: unknown): v is Fact => isRecord(v) && typeof v['kind'] === 'string' && isRecord(v['data']);
  const isStep = (v: unknown): v is Step => isRecord(v) && typeof v['step'] === 'string';
  window.addEventListener('message', (e) => {
    const data: unknown = e.data;
    if (!isRecord(data) || data['briefy'] !== 'fact' || !isFact(data['fact'])) return;
    const f = data['fact'];
    facts.push(f);
    for (const l of listeners) l(f);
  });

  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  const asLine = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const asElement = (v: unknown): Element | null => (v instanceof Element ? v : null);
  /** Another script's mark on the window, once every function wanted is on it: one of them called by name, its
   *  answer read as the shape wanted, never trusted. */
  const markOf = (name: string, keys: readonly string[]): Call | null => {
    const m: unknown = Reflect.get(globalThis, name);
    if (!isRecord(m) || keys.some((k) => typeof m[k] !== 'function')) return null;
    return (key, args): unknown => { const fn: unknown = m[key]; return typeof fn === 'function' ? Reflect.apply(fn, m, args) : undefined; };
  };
  const mirror = (): Mirror | null => {
    const call = markOf(MIRROR, ['elementOf', 'find', 'coverOf', 'changed']);
    const guard = (v: unknown): Guard | null => isRecord(v) && Object.values(v).every((x) => typeof x === 'string') ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) : null;
    return call === null ? null : { nameOf: (el) => asLine(call('nameOf', [el])) ?? '', currentGuard: (el) => guard(call('currentGuard', [el])), elementOf: (ref) => asElement(call('elementOf', [ref])), heirOf: (n) => (n.observation === undefined || KEPT.has(n.does ?? '') ? null : asElement(call('heirOf', [n.ref, n.observation]))), replaced: (n) => n.observation !== undefined && KEPT.has(n.does ?? '') && call('tookOver', [n.ref, n.observation]) === true, find: (role, name) => { const v = call('find', [role, name]); return asElement(v) ?? { same: isRecord(v) && v['same'] === true, said: isRecord(v) ? asLine(v['said']) ?? '' : '' }; }, coverOf: (el) => asLine(call('coverOf', [el])), changed: (ref, el, observation) => asLine(call('changed', [ref, el, observation])) };
  };
  const settle = (): Settle | null => {
    const call = markOf(SETTLE, ['acting', 'acted', 'placed', 'scrolled', 'settled', 'quiet']);
    const word = async (v: unknown): Promise<string | null> => { const said: unknown = await v; return typeof said === 'string' ? said : null; };
    return call === null ? null : { acting: (step) => { call('acting', [step]); }, acted: (step) => { call('acted', [step]); }, placed: (el) => { call('placed', [el]); }, scrolled: (dir) => asLine(call('scrolled', [dir])), settled: (ms) => word(call('settled', [ms])), quiet: (ms) => word(call('quiet', [ms])) };
  };
  const typing = (): Typing | null => {
    const call = markOf(TYPING, ['text', 'key', 'inDialog', 'keysGo']);
    return call === null ? null : { text: async (el, value) => { await call('text', [el, value]); }, key: (line) => asLine(call('key', [line])), inDialog: (not) => asElement(call('inDialog', [not])), keysGo: (named, o) => asElement(call('keysGo', [named, o])) ?? named };
  };
  const say = (n: Named): string => n.ref ?? `${n.role ?? ''} "${n.name ?? ''}"`.trim();
  const namedOption = (n: Named): boolean => n.ref === undefined && n.role === 'option' && (n.name ?? '').trim() !== '';
  /** The runner's word for a ref that means something else now (T46): what the ladder reads (`drive/heal.ts`). */
  const CHANGED = ' changed since it was read: ';
  /** The element a step's ref names, while the page still has it — and, for an act on it, while it still means
   *  what the snapshot listed (T46): one that means something else now is nobody's, and the error says what moved. */
  const byRef = (ref: string, m: Mirror, o: { readonly guarded: boolean }, { observation, ...n }: Named): Found | null => {
    const el = m.replaced({ ...n, ref, observation }) ? null : m.elementOf(ref) ?? m.heirOf({ ...n, ref, observation });
    if (el === null && observation !== undefined) return { el: null, error: `${ref}${CHANGED}the original target is no longer in this document` };
    const moved = el === null || (!o.guarded && observation === undefined) ? null : m.changed(ref, el, observation);
    if (moved !== null) return { el: null, error: `${ref}${CHANGED}${moved}` };
    return el === null ? null : { el, m, error: null };
  };
  /** The element a step names by its words — the one whose name is exactly them — or why not, with the candidates'
   *  lines for the author to name one by its ref: a near name or one of two alike is never pressed here. */
  const byName = (n: Named, m: Mirror): Found => {
    const found = m.find(n.role ?? '', n.name ?? '');
    const pick = found instanceof Element ? '' : `${found.said} — name one by its ref`;
    return found instanceof Element ? { el: found, m, error: null } : { el: null, error: found.same ? `${say(n)} is the exact name of ${pick}` : `nothing called ${say(n)} on this page${found.said === '' ? '' : `; the nearest: ${pick}`}` };
  };
  /** The element a step names: by ref while the page still has it, else by its words — or why not. */
  const targetOf = (n: Named, o = { guarded: true }): Found => {
    const m = mirror();
    if (m === null) return { el: null, error: 'the mirror is not in this page' };
    const found = n.ref === undefined ? null : byRef(n.ref, m, o, n);
    if (found !== null) return found;
    if (n.ref !== undefined && n.name === undefined) return { el: null, error: `${n.ref} is stale: the page no longer has it` };
    return byName(n, m);
  };
  const visible = (el: Element): boolean => el instanceof HTMLElement && el.checkVisibility();
  const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const editable = (el: Element): boolean => isField(el) || (el instanceof HTMLElement && el.isContentEditable);

  const mouse = (el: Element, type: string): void => {
    const r = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, composed: true, clientX: r.x + r.width / HALF, clientY: r.y + r.height / HALF, button: 0 };
    el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerId: 1, isPrimary: true }) : new MouseEvent(type, init));
  };
  /** A press as a page sees one: pointer and mouse down, focus, up, click — on the element's own centre. */
  const press = (el: Element): null => {
    for (const type of ['pointerdown', 'mousedown']) mouse(el, type);
    if (el instanceof HTMLElement) el.focus();
    for (const type of ['pointerup', 'mouseup']) mouse(el, type);
    if (el instanceof HTMLElement) el.click();
    else mouse(el, 'click');
    return null;
  };

  /** On a door where every press is the browser's own (T44), a click is not made by script at all: said so, and
   *  the daemon presses it — and the next one, and the next. */
  const REAL = "the click is the browser's to make";
  /** Where that press goes (T44): the element's box once scrolled into view — the snapshot's is from before the
   *  scroll — read as the mirror reads one. */
  let realBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null = null;
  /** Whether this program's presses are the browser's, as on such a door or where the daemon asked; and whether the step
   *  under way has sent its input, or part of it. */
  let real = trust.real, sent = false;
  const wasSent = (): boolean => sent;
  const boxNow = (el: Element): NonNullable<typeof realBox> => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  /** A click refused because something is over the element (T37): the word the ladder reads (`drive/heal.ts`). */
  const COVERED = ' is covered by ';
  const brought = (el: Element): void => { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); settle()?.placed(el); };
  /** Why the script puts no pointer on an element, brought into view first: something covers it, or the press is the
   *  browser's, at the box kept here; a site known to refuse a script's click is not clicked by script at all. */
  const unmade = (n: Named, { el, m }: Extract<Found, { error: null }>): string | null => {
    brought(el);
    const cover = m.coverOf(el);
    if (cover === null && real) realBox = boxNow(el);
    return cover !== null ? `${say(n)}${COVERED}${cover}` : real ? REAL : null;
  };
  /** The last click this program made and what the page had done up to it: which step it was, how much had
   *  moved, how many facts had arrived. What a *later* failure is read against — a click is never judged on
   *  its own, because a page that answers a press in three hundred milliseconds looks exactly like a page
   *  that refused it in one, and pressing again for real would be a second press nobody asked for. */
  let lastPress: { readonly index: number; readonly moved: number; readonly facts: number; /** Nothing pressed: made for real with no failure after it, and, for one with no ref in the top document, where its element stands then. */ readonly over?: true; readonly el?: Element } | null = null, acted = -1, actedBefore = -1;
  /** The facts that are a page's answer to something: an `idle` or a `loaded` says only that nothing is. */
  const answered = (): number => facts.filter((f) => f.kind !== 'idle' && f.kind !== 'loaded').length;
  /** Everything the page has changed since the runner was installed: one observer, counted, so a click can be
   *  asked whether anything at all moved because of it without a second one being made per click. Its records
   *  are taken by hand as well as delivered — a handler's changes are queued the instant it runs, but the
   *  callback is a microtask, and the question "did that click do anything" is asked before one runs. */
  let moved = 0;
  const watcher = new MutationObserver((records) => { moved += records.length; });
  watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const movedNow = (): number => (moved += watcher.takeRecords().length);
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  /** A click, and what the page had done when it was made. Nothing is concluded here and nothing waits: a
   *  page that answers a press in three hundred milliseconds is a page that answered it. A field is clicked to
   *  put the cursor in it and owes nothing either way, so it is not worth remembering. An element with something
   *  over its centre once scrolled into view (T37) gets no event at all — by script or for real, the press would
   *  land on the cover — and the step fails with the cover's line. */
  const click = (n: Named, at: number): string | null => {
    const found = targetOf(n);
    if (found.el === null) return found.error;
    if (found.el.matches(':disabled') || found.el.getAttribute('aria-disabled') === 'true') return `${say(n)} is disabled`;
    const off = unmade(n, found);
    if (off !== null) return off;
    lastPress = editable(found.el) ? null : { index: at, moved: movedNow(), facts: answered() };
    return press(found.el);
  };

  /** A click whose element a dialog covers, as a person makes it (2026-09-24, Google Flights): a field already
   *  opened into that dialog — "Where to?" once the origin is picked — is where the keys go, and the click is taken.
   *  Any other cover is said with its ref and left as it is: it may hold words not yet saved, and whether it goes
   *  is the step author's choice. */
  const clickPast = async (n: Named, at: number): Promise<string | null> => {
    // Suggestions can arrive after typing's short wait. Wait for this exact named option, without pressing
    // anything; click resolves it again and keeps the normal disabled, stale-ref and obstruction checks.
    if (namedOption(n)) await until(() => targetOf(n).el !== null, OPTION_MS, say(n));
    const first = click(n, at);
    const el = first?.includes(`${COVERED}dialog `) === true ? targetOf(n).el : null;
    return el !== null && editable(el) && (typing()?.inDialog(el) ?? null) !== null ? null : first;
  };

  /** The click right before the failure, or the hover that is the last step done that acted (`acted`, or the one before
   *  it where the step that failed acted): waits and checks after it leave the pointer where it was, so a menu only a real
   *  pointer opens is still the hover's to open. With no failure only a hover is asked about: a second one presses nothing
   *  twice. A covered element explains its own failure, so the click before it is not made again. */
  const pressBefore = (error: string, done: number): typeof lastPress => (lastPress !== null && !error.includes(COVERED) && ((lastPress.over === true && lastPress.index === (error !== '' && acted === done ? actedBefore : acted)) || (error !== '' && lastPress.index === done - 1)) ? lastPress : null);
  /** The click this program made that the page never answered, when the failure points straight at it (T6
   *  row 3): the step that failed is the one right after the click, and between them the page changed nothing
   *  and fetched nothing — after one last `trustMs` of grace, which is paid only by a program already
   *  failing. That is what a site checking `isTrusted` leaves behind, and it is the only shape a real press is
   *  made for. */
  const ignored = async (error: string, done: number): Promise<{ readonly untrusted?: number; readonly real?: boolean; readonly box?: NonNullable<typeof realBox> }> => {
    if (error === REAL) return { untrusted: done, real: true, ...(realBox === null ? {} : { box: realBox }) };
    const p = pressBefore(error, done);
    if (p === null) return {};
    await sleep(trust.ms);
    // A hover gives its element's box as it stands now: a step named by its role and words, as a kept flow's are, has no ref
    // for the daemon to find it by, and a step after it may have scrolled. No mutation since says the element is still there.
    return movedNow() === p.moved && answered() === p.facts ? { untrusted: p.index, ...(p.el === undefined ? {} : { box: boxNow(p.el) }) } : {};
  };

  /** Text into a field: what it held is replaced. The typing script does the edit (T41, R6). A field that is
   *  covered, or an element that is no field, whose click opened a dialog with the focus in its own field, is
   *  typed as a person types: into the field that has the focus (2026-09-24, Google Flights' "Where to?"). */
  const type = async (n: Named, text: string): Promise<string | null> => {
    const found = targetOf(n);
    if (found.el === null) return found.error;
    const el = typing()?.keysGo(found.el, { covered: found.m.coverOf(found.el) !== null }) ?? found.el;
    if (!editable(el) || !(el instanceof HTMLElement)) return `${say(n)} is not a field`;
    if (el.matches(':disabled') || (isField(el) && el.readOnly)) return `${say(n)} cannot be typed into`;
    const t = typing();
    if (t === null) return 'the typing script is not in this page';
    brought(el);
    el.focus();
    await t.text(el, text);
    return null;
  };
  /** A kept secret (T43) is typed on the origin it was kept for, and nowhere else: a click earlier in the same
   *  program may have loaded another site, and a step may be in a frame of one. */
  const typeOn = (s: Extract<Step, { step: 'type' }>): Promise<string | null> => (s.origin === undefined || s.origin === location.origin ? type(s, s.text) : Promise.resolve(`the kept secret is for ${s.origin} and this page is ${location.origin} — not typed`));
  /** One key or a chord on what has focus. */
  const key = (text: string): string | null => {
    const t = typing();
    // The script's null is the key pressed and nothing wrong: not what `??` would read it as.
    return t === null ? 'the typing script is not in this page' : t.key(text);
  };

  /** The pointer over an element (T41): for a menu or a tip that opens on hover; the wait after is the planner's.
   *  A cover refuses it as it does a click — the pointer would be over the cover — and a page that ignores a
   *  script's pointer gets the real one by the rule a click does (`lastPress`, T6 row 3), a move and no press. */
  const hover = (n: Named, at: number): string | null => {
    const found = targetOf(n);
    if (found.el === null) return found.error;
    const off = unmade(n, found);
    if (off !== null) return off;
    lastPress = { index: at, moved: movedNow(), facts: answered(), over: true, ...(n.ref === undefined && window.parent === window ? { el: found.el } : {}) };
    for (const type of HOVER) mouse(found.el, type);
    return null;
  };

  const scroll = (n: Named, dir: 'up' | 'down' | undefined): string | null => {
    const page = settle();
    if (n.ref === undefined && n.name === undefined) return page === null ? 'scroll: the page is not read yet' : page.scrolled(dir);
    const found = targetOf(n, { guarded: false });
    if (found.el === null) return found.error;
    page?.placed(found.el);
    found.el.scrollIntoView({ block: 'center', behavior: 'instant' });
    return null;
  };

  const ariaSelect = async (n: Named, value: string, found: Extract<Found, { error: null }>): Promise<string | null> => {
    if (trust.real) return 'ARIA selection requires a scripted option press; native-only selection is unsupported';
    if (n.ref === undefined) return 'ARIA selection needs an observed control ref';
    const input = markOf(TYPING, ['select']);
    if (input === null || found.m.currentGuard(found.el) === null) return 'ARIA selection helpers are unavailable; reload this page';
    const result: unknown = await input('select', [found.el, value, { mirror: found.m, original: () => targetOf(n).error, same: () => found.m.elementOf(n.ref ?? '') === found.el, press: (el: Element) => { sent = true; press(el); }, ms: OPTION_MS }]);
    return typeof result === 'string' || result === null ? result : 'ARIA selection returned no result';
  };
  /** An option by its words or its value; ARIA choices stay inside their observed combobox. */
  const select = async (n: Named, value: string): Promise<string | null> => {
    lastPress = null;
    const found = targetOf(n);
    if (found.el === null) return found.error;
    if (!(found.el instanceof HTMLSelectElement)) return ariaSelect(n, value, found);
    const want = collapse(value).toLowerCase();
    const option = [...found.el.options].find((o) => collapse(o.textContent).toLowerCase() === want || o.value.toLowerCase() === want);
    if (option === undefined) return `${say(n)} has no option "${value}"`;
    found.el.value = option.value;
    found.el.dispatchEvent(new Event('input', { bubbles: true }));
    found.el.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  };

  /** The page's words as a person sees them, open shadow roots' among them (T39); the light tree's alone with no tree script. */
  const pageText = (): string => { const words = markOf(TREE, ['text'])?.('text', []); return (typeof words === 'string' ? words : document.body.innerText).toLowerCase(); };
  const present = (selector: string): number => [...document.querySelectorAll(selector)].filter(visible).length;
  const openDialog = (): Element | null => [...document.querySelectorAll(DIALOGS)].find(visible) ?? null;
  const dialogHolds = (value: string): boolean => {
    const open = openDialog();
    if (value === 'closed') return open === null;
    return open !== null && (value === 'open' || collapse(open.textContent).toLowerCase().includes(value.toLowerCase()));
  };
  /** Whether a fact holds on the page now. */
  const holds = (e: Extract<Step, { step: 'expect' }>): boolean => {
    switch (e.fact) {
      case 'route':
        return location.href.includes(e.value);
      case 'text':
        return pageText().includes(e.value.toLowerCase());
      case 'selector':
        return e.n === undefined ? present(e.value) > 0 : present(e.value) === e.n;
      case 'dialog':
        return dialogHolds(e.value);
      case 'count':
        return e.n === undefined ? document.querySelectorAll(e.value).length > 0 : document.querySelectorAll(e.value).length === e.n;
    }
  };
  const expect = (e: Extract<Step, { step: 'expect' }>): string | null => (holds(e) ? null : `expected ${e.fact} ${e.value}${e.n === undefined ? '' : ` ×${String(e.n)}`}, and it does not hold`);

  /** Until `check` holds — looked at again on every mutation and every fact — or `ms` pass. */
  const until = (check: () => boolean, ms: number, what: string): Promise<string | null> =>
    new Promise((resolve) => {
      if (check()) {
        resolve(null);
        return;
      }
      const observer = new MutationObserver(() => { look(); });
      const onFact = (): void => { look(); };
      const timer = setTimeout(() => {
        off();
        resolve(`${what} did not come within ${String(ms)} ms`);
      }, ms);
      const off = (): void => {
        observer.disconnect();
        listeners.delete(onFact);
        clearTimeout(timer);
      };
      const look = (): void => {
        if (!check()) return;
        off();
        resolve(null);
      };
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      listeners.add(onFact);
    });
  /** The settle script's word (T45): `idle` by the frame rule, `quiet` by the old one. */
  const untilSettled = (how: 'settled' | 'quiet', ms: number): Promise<string | null> => settle()?.[how](ms) ?? Promise.resolve('the settle script is not in this page');
  const idled = (after: string | undefined, ms: number): Promise<string | null> => { if (after !== undefined) settle()?.acted(after); return untilSettled('settled', ms); };
  /** `since` is where the facts stood before the last act: a route the act caused counts for the wait after it. A
   *  named route the page is on already holds too (T44): the press that took it there was the daemon's, between
   *  programs — the browser's own click on a door where every press is — so its route fact predates this one. */
  const wait = (w: Extract<Step, { step: 'wait' }>, since: number): Promise<string | null> => {
    const ms = w.timeoutMs ?? waitMs, value = w.value ?? '';
    switch (w.signal) {
      case 'route':
        return until(() => (value !== '' && location.href.includes(value)) || facts.slice(since).some((f) => f.kind === 'route' && f.data.url.includes(value)), ms, `a route${value === '' ? '' : ` to ${value}`}`);
      case 'idle':
        return idled(w.after, ms);
      case 'quiet':
        return untilSettled('quiet', ms);
      case 'selector':
        return until(() => present(value) > 0, ms, value);
      case 'text':
        return until(() => pageText().includes(value.toLowerCase()), ms, `"${value}"`);
    }
  };

  /** Whether a native box was called since the last look, the mark cleared either way. A document that has just come
   *  has no root element yet. */
  const boxed = (): boolean => {
    const marked = document.querySelector(`:root[${BOX}]`);
    marked?.removeAttribute(BOX);
    return marked !== null;
  };

  const act = (s: Step, since: number, at: number): Promise<string | null> => {
    switch (s.step) {
      case 'click': return clickPast(s, at);
      case 'hover': return Promise.resolve(hover(s, at));
      // The browser's own step (T40): the backend takes it before the program comes here; nothing to do.
      case 'dialog': return Promise.resolve(null);
      case 'type': return typeOn(s);
      case 'key': return Promise.resolve(key(s.text));
      case 'scroll': return Promise.resolve(scroll(s, s.dir));
      case 'select': return select(s, s.value);
      case 'wait': return wait(s, since);
      case 'expect': return Promise.resolve(expect(s));
    }
  };
  const choiceRefusal = (s: Step): string | null => s.step === 'select' ? asLine(markOf(TYPING, ['choiceRefusal'])?.('choiceRefusal', [s.ref, mirror()])) : null;
  /** A bound ref is checked before dispatch, while the step has sent no input. */
  const preflight = (s: Step, observations: unknown): { readonly step: Step; readonly changed: string | null } => {
    if (!('ref' in s) || s.ref === undefined || !isRecord(observations) || !Object.hasOwn(observations, s.ref)) return { step: s, changed: choiceRefusal(s) };
    const observation = asLine(observations[s.ref]) ?? 'unobserved', m = mirror();
    return { step: Object.assign({}, s, { observation }), changed: (m === null ? null : byRef(s.ref, m, { guarded: true }, { ...s, observation })?.error) ?? choiceRefusal(s) };
  };
  const run = async (steps: readonly Step[], observations: unknown, at: { done: number; acts: boolean }): Promise<Answer> => {
    const from = facts.length;
    let since = from, done = 0; lastPress = null; acted = actedBefore = -1; boxed();
    for (const s of steps) {
      const { step, changed } = preflight(s, observations);
      if (changed !== null) return { of: 'run', done, error: `step ${String(done + 1)} ${s.step}: ${changed}`, facts: facts.slice(from), needsObservation: true };
      // Said before the step, so the worker knows which one left the page when this runner goes with it.
      void chrome.runtime.sendMessage({ type: 'stepped', done }).catch(() => undefined);
      if (s.step !== 'wait' && s.step !== 'expect') { at.acts = true; actedBefore = acted; acted = done; settle()?.acting(s.step); since = facts.length; }
      sent = false;
      const error = await act(step, since, done);
      if (error !== null) return { of: 'run', done, error: `step ${String(done + 1)} ${s.step}: ${error}`, facts: facts.slice(from), ...(wasSent() ? { sent: true } : {}), ...(await ignored(error, done)) };
      at.done = done += 1;
      // A native box opened during the step (T40 row 4): the program ends here, and the batch with it.
      if (boxed()) break;
    }
    return { of: 'run', done, error: '', facts: facts.slice(from), ...(await ignored('', done)) };
  };

  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: Answer) => void) => {
    if (!isRecord(m) || m['type'] !== 'run' || !Array.isArray(m['steps'])) return false;
    real = trust.real || m['real'] === true;
    const steps = m['steps'].filter(isStep), at = { done: 0, acts: false }, from = facts.length;
    // An error of these scripts is an answer too, or the asker waits for nothing. An act begun by then may have reached the page.
    void run(steps, m['observations'], at).then(sendResponse, (e: unknown) => { sendResponse({ of: 'run', done: at.done, error: `step ${String(at.done + 1)} ${steps[at.done]?.step ?? ''}: the page's script broke off: ${String(e)}`, facts: facts.slice(from), ...(at.acts ? { sent: true } : {}) }); });
    return true;
  });
};
