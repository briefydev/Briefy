import type { Mirror, Selection } from './content-runner-types.js';
// Typing (T5, T45): text into a field or an editor, and a key or a chord on what has focus — the events a page
// hears when a person types, dispatched in the isolated world beside the runner (`content-runner.ts`), which
// finds the element and hands it here; the runner's own file is full (R6, T41). A field takes one `insertText`
// edit where it can and key by key where it did not; a combobox is then given its options' moment (T45 row 2)
// through the settle script's mark, so the suggestion is there for the next step with no wait written.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.
export const installTyping = (): void => {
  const MARK = '__briefyTyping';
  if (Reflect.has(globalThis, MARK)) return;
  const SETTLE = '__briefySettle';
  /** A field whose options come as it is typed into (T45 row 2): typing waits for one before the next step. */
  const COMBOBOX = '[role="combobox"], [aria-autocomplete], [aria-controls]';
  const KEYS: Record<string, string> = { enter: 'Enter', return: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab', space: ' ', backspace: 'Backspace', delete: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown' };
  const MODIFIERS: Record<string, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'> = { ctrl: 'ctrlKey', control: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', option: 'altKey', meta: 'metaKey', cmd: 'metaKey' };

  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  /** The settle script's options wait, when it is in this page. */
  const options = async (el: Element): Promise<void> => {
    const m: unknown = Reflect.get(globalThis, SETTLE);
    if (!isRecord(m) || typeof m['options'] !== 'function') return;
    await Reflect.apply(m['options'], m, [el]);
  };
  const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

  /** The value as the page's own framework sees it set — through the prototype's setter, so a wrapped `value`
   *  is not fooled — then the `input` event of one `insertText` edit. */
  const setValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string, data: string): void => {
    Reflect.set(el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value', value, el);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data }));
  };
  const keyEvent = (el: Element, type: string, key: string): boolean => el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, composed: true }));
  /** Key by key: down, the value grown by one, up — for a field that did not take one edit. */
  const perKey = (el: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
    setValue(el, '', '');
    for (const ch of text) {
      keyEvent(el, 'keydown', ch);
      keyEvent(el, 'keypress', ch);
      setValue(el, el.value + ch, ch);
      keyEvent(el, 'keyup', ch);
    }
  };
  /** One edit into an editor: its content replaced by the text, said as `beforeinput` and `input`. */
  const editorText = (el: HTMLElement, text: string): void => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (!el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }))) return;
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  };
  /** One edit into a plain field, key by key where it did not take one, then a combobox's options' moment. */
  const fieldText = async (el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> => {
    setValue(el, text, text);
    if (el.value !== text) perKey(el, text);
    if (el.matches(COMBOBOX)) await options(el);
  };
  /** Text into a focused field or editor: what it held is replaced. One `insertText` edit where the element
   *  takes it and key by key where it did not; never a password read back. */
  const text = (el: HTMLElement, value: string): Promise<void> => {
    if (isField(el)) return fieldText(el, value);
    editorText(el, value);
    return Promise.resolve();
  };

  const chordOf = (line: string): { readonly key: string; readonly init: KeyboardEventInit } => {
    const parts = line.split('+').map((p) => p.trim()).filter((p) => p !== '');
    const last = parts.at(-1) ?? '';
    const key = KEYS[last.toLowerCase()] ?? last;
    const init: Record<string, boolean> = {};
    for (const p of parts.slice(0, -1)) {
      const mod = MODIFIERS[p.toLowerCase()];
      if (mod !== undefined) init[mod] = true;
    }
    return { key, init };
  };
  /** A form's own answer to Enter, which a synthetic key never triggers: the field's form is submitted. */
  const enterOn = (el: Element): void => {
    if (el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement) el.click();
    else if (el instanceof HTMLInputElement && el.form !== null) el.form.requestSubmit();
  };
  /** One key or a chord on what has focus. */
  /** What has focus, down through open shadow roots (T39): the document names the host, the root the field in it. */
  const focused = (): Element => {
    let el = document.activeElement ?? document.body;
    for (let deeper = el.shadowRoot?.activeElement ?? null; deeper !== null; deeper = el.shadowRoot?.activeElement ?? null) el = deeper;
    return el;
  };
  const key = (line: string): string | null => {
    const el = focused();
    const { key: k, init } = chordOf(line);
    if (k === '') return 'no key named';
    const down = el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true, ...init }));
    if (down && k === 'Enter') enterOn(el);
    if (down && k === ' ' && el instanceof HTMLButtonElement) el.click();
    el.dispatchEvent(new KeyboardEvent('keyup', { key: k, bubbles: true, cancelable: true, composed: true, ...init }));
    return null;
  };

  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  /** Where a person's keys go now, when it is not the element named: a field that has focus inside a dialog that
   *  opened over the page — the search box a combobox opens on Google Flights, Airbnb, Booking (2026-09-24). */
  const typable = (el: Element): boolean => isField(el) || (el instanceof HTMLElement && el.isContentEditable);
  const inDialog = (not: Element): Element | null => {
    const el = focused();
    return el !== not && typable(el) && el.closest(DIALOGS) !== null ? el : null;
  };
  /** The element a `type` named for goes into: itself, or — covered, or no field — the dialog's focused field. */
  const keysGo = (named: Element, o: { readonly covered: boolean }): Element => (o.covered || !typable(named) ? (inDialog(named) ?? named) : named);

  const normalized = (value: string): string => value.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const disabled = (el: Element): boolean => el.matches(':disabled, [aria-disabled="true"], [readonly]');
  const visible = (el: Element): boolean => el instanceof HTMLElement && el.isConnected && el.checkVisibility() && el.closest('[hidden], [inert], [aria-hidden="true"]') === null;
  const association = (el: Element): string => {
    const controls = el.getAttribute('aria-controls');
    return (controls === null || controls === '' ? el.getAttribute('aria-owns') ?? '' : controls).trim();
  };
  const popupOf = (el: Element): Element | null => {
    const ids = association(el).split(/\s+/u).filter(Boolean);
    if (ids.length !== 1) return null;
    const root = el.getRootNode();
    const id = ids[0] ?? '';
    return root instanceof ShadowRoot ? root.getElementById(id) : el.ownerDocument.getElementById(id);
  };
  /** Some select-only controls point at an empty hidden placeholder and reveal the choices elsewhere. */
  const listboxSelection = (el: Element): 'exact' | 'observe' | null => {
    if (el.getAttribute('role') !== 'combobox' || el instanceof HTMLSelectElement) return null;
    const popup = popupOf(el);
    if (popup?.getAttribute('role') !== 'listbox') return null;
    const placeholder = !typable(el) && popup.getAttribute('aria-hidden') === 'true' && popup.querySelector('[role="option"]') === null;
    return placeholder ? 'observe' : 'exact';
  };
  const choiceRefusal = (ref: string | undefined, mirror: Mirror | null): string | null => {
    const el = ref === undefined ? null : mirror?.elementOf(ref);
    return el && listboxSelection(el) === 'observe' ? 'the linked list has no exposed choices. Open the picker and observe its visible options.' : null;
  };
  const choices = (popup: Element, value: string, s: Selection): readonly Element[] => [...popup.querySelectorAll('[role="option"]')].filter((el) => {
    if (!visible(el) || disabled(el) || el.closest('[role="listbox"]') !== popup) return false;
    return normalized(s.mirror.nameOf(el)) === value || normalized(el.getAttribute('value') ?? '') === value;
  });
  /** Only this command's exact input edit and expansion may change the original control meaning. */
  const controlCheck = (el: Element, s: Selection): { readonly check: () => string | null; readonly opening: () => void; readonly filtering: (value: string) => void } | null => {
    const before = s.mirror.currentGuard(el);
    if (before === null) return null;
    let expectedValue = isField(el) ? el.value : before['value'];
    let expanded = before['expanded'];
    return {
      opening: () => { expanded = 'true'; },
      filtering: (value) => { expectedValue = value; },
      check: () => {
        if (!s.same() || !el.isConnected) return 'the original combobox changed or left the document';
        const now = s.mirror.currentGuard(el);
        if (now === null) return 'the combobox meaning is unavailable';
        const field = Object.keys(before).find((key) => key !== 'value' && key !== 'expanded' && before[key] !== now[key]);
        if (field !== undefined) return `combobox ${field} changed during selection`;
        if ((isField(el) ? el.value : now['value']) !== expectedValue || now['expanded'] !== expanded) return 'combobox value or expansion changed during selection';
        return disabled(el) || el.closest('[inert]') !== null ? 'the combobox is disabled, read-only or inert' : null;
      },
    };
  };
  type CheckedControl = NonNullable<ReturnType<typeof controlCheck>>;
  /** An open popup is acted on directly when no change to its opener is needed. */
  const openChoice = (el: Element, value: string, s: Selection): boolean => {
    if (el.getAttribute('aria-expanded') !== 'true') return false;
    const popup = popupOf(el);
    if (popup?.getAttribute('role') !== 'listbox' || !visible(popup)) return false;
    return !isField(el) || normalized(el.value) === normalized(value) || choices(popup, normalized(value), s).length > 0;
  };
  const prepareSelection = (el: HTMLElement, value: string, s: Selection, control: CheckedControl): string | null => {
    if (openChoice(el, value, s)) return s.original() ?? control.check();
    if (!visible(el)) return 'the combobox is not visible';
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const refused = s.original() ?? control.check() ?? s.mirror.coverOf(el);
    if (refused !== null) return refused;
    if (el.getAttribute('aria-expanded') !== 'true') { control.opening(); s.press(el); }
    const changed = control.check();
    if (changed !== null) return changed;
    return filterSelection(el, value, s, control);
  };
  const filterSelection = (el: HTMLElement, value: string, s: Selection, control: CheckedControl): string | null => {
    if (!isField(el) || normalized(el.value) === normalized(value)) return control.check();
    el.focus();
    const stopped = control.check() ?? s.mirror.coverOf(el);
    if (stopped !== null) return stopped;
    control.filtering(value);
    setValue(el, value, value);
    return control.check();
  };
  /** One observed combobox, one explicitly owned listbox, one exact choice. Never searches the page. */
  const select = async (el: Element, value: string, s: Selection): Promise<string | null> => {
    const want = normalized(value);
    if (!(el instanceof HTMLElement) || el.getAttribute('role') !== 'combobox' || want === '') return 'selection needs a combobox and a nonempty exact value';
    if (!['listbox', null].includes(el.getAttribute('aria-haspopup'))) return 'only an ARIA listbox popup can be selected';
    const control = controlCheck(el, s);
    if (control === null) return 'the original combobox meaning is unavailable';
    const associationBefore = association(el);
    const prepared = prepareSelection(el, value, s, control);
    if (prepared !== null) return prepared;
    return chooseWhenReady(el, want, s, { control, associationBefore });
  };
  const chooseWhenReady = (el: Element, value: string, s: Selection, state: { readonly control: CheckedControl; readonly associationBefore: string }): Promise<string | null> => new Promise((resolve) => {
    let associationSeen = state.associationBefore, popupSeen: Element | null = null, finished = false;
    const finish = (error: string | null): void => { if (finished) return; finished = true; clearTimeout(timer); observer.disconnect(); resolve(error); };
    const related = (): Element | string | null => {
      const current = association(el);
      if (associationSeen !== '' && current !== associationSeen) return 'combobox popup association changed during selection';
      associationSeen = current;
      const popup = popupOf(el);
      if (popup === null) return null;
      if (popupSeen !== null && popupSeen !== popup) return 'combobox popup changed during selection';
      popupSeen = popup;
      return popup.getAttribute('role') === 'listbox' ? popup : 'only an explicitly associated listbox can be selected';
    };
    const look = (): void => {
      if (finished) return;
      const changed = state.control.check();
      if (changed !== null) { finish(changed); return; }
      const popup = related();
      if (typeof popup === 'string') { finish(popup); return; }
      if (popup === null || !visible(popup)) return;
      const matches = choices(popup, value, s);
      if (matches.length > 1) { finish('more than one enabled option exactly matches the requested value'); return; }
      const option = matches[0];
      if (option === undefined) return;
      finish(chooseOption(option, popup, { value, s, check: () => state.control.check() ?? (related() === popup ? null : 'combobox popup changed before selection') }));
    };
    const observer = new MutationObserver(look);
    const timer = setTimeout(() => { finish('the associated listbox has no unique exact option before the selection deadline'); }, s.ms);
    const watching = { subtree: true, childList: true, attributes: true, characterData: true };
    observer.observe(el.ownerDocument, watching);
    const root = el.getRootNode();
    if (root !== el.ownerDocument) observer.observe(root, watching);
    look();
  });
  const sameMeaning = (before: Readonly<Record<string, string>> | null, now: Readonly<Record<string, string>> | null): boolean => before !== null && now !== null && Object.keys(before).every((key) => before[key] === now[key]);
  const chooseOption = (option: Element, popup: Element, selection: { readonly value: string; readonly s: Selection; readonly check: () => string | null }): string | null => {
    const { value, s, check } = selection;
    const before = s.mirror.currentGuard(option), popupBefore = s.mirror.currentGuard(popup);
    option.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const refused = check() ?? s.mirror.coverOf(option);
    if (refused !== null) return refused;
    const matches = choices(popup, value, s), now = s.mirror.currentGuard(option);
    if (!sameMeaning(before, now) || !sameMeaning(popupBefore, s.mirror.currentGuard(popup))) return 'option or popup changed before selection';
    if (matches.length !== 1 || matches[0] !== option) return 'the exact option changed before selection';
    s.press(option);
    return null;
  };

  Reflect.set(globalThis, MARK, { text, key, inDialog, keysGo, select, listboxSelection, choiceRefusal });
};
