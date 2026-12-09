// The code names' page-world half (T6, row 2): the component that rendered a nameless element, read where only
// the page's own world can read it — React leaves its fiber on the node under a `__reactFiber$…` key, Vue its
// component under `__vueParentComponent`, and an isolated world sees neither (expandos are per world). Asked by
// `content-look.ts` with one DOM event on the element, answered on the same element with a second, in the same
// call stack: a string detail crosses the worlds, an object would not. The name is the nearest component up
// from the element — or from the icon inside it — that is not a generic wrapper (`Button`, `Tooltip`,
// `styled.div`); a dev build has names, a minified one has letters, and letters are not a name.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func, world: 'MAIN' })`, `pages.ts`): the body
// is serialised and run in the page's own world; it reaches nothing outside itself.
export const installCode = (): void => {
  const MARK = '__briefyCode';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  /** How far up from the element a component's name still describes it: past this it is the page. */
  const HOPS = 6;
  /** A name shorter than this is a minified one, or `a`, `b`: not a name. */
  const MIN_NAME = 3;
  const GENERIC = /^(?:fragment|suspense|provider|consumer|context|portal|transition|slot|slottable|primitive|root|trigger|content|button|iconbutton|icon|svg|link|anchor|box|flex|stack|grid|tooltip|tooltiptrigger|popover|memo|forwardref|styled|anonymous|component|wrapper|item|list|row|col|cell|text|span|div)$/iu;
  const ASK = 'briefy:codename';
  const SAY = 'briefy:codename:is';

  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  /** A React type's name: a function's display name or its own, a wrapper's inner (`memo`, `forwardRef`). */
  const typeName = (t: unknown, depth = 0): string => {
    if (depth > HOPS) return '';
    if (typeof t === 'function') return str(Reflect.get(t, 'displayName')) || t.name;
    if (!isRecord(t)) return '';
    return str(t['displayName']) || typeName(t['render'], depth + 1) || typeName(t['type'], depth + 1);
  };
  /** A name that says something: three letters or more, not a wrapper's, not `styled.x`. */
  const telling = (name: string): boolean => name.length >= MIN_NAME && !GENERIC.test(name) && !name.includes('.') && !name.startsWith('Styled(') && !/^[a-z]/u.test(name);
  const fiberOf = (el: Element): unknown => {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    return key === undefined ? null : Reflect.get(el, key);
  };
  /** Up the fiber tree from the element, the first component with a telling name. */
  const reactName = (el: Element): string => {
    let f: unknown = fiberOf(el);
    for (let hop = 0; hop < HOPS && isRecord(f); hop += 1) {
      const name = typeName(f['type']);
      if (telling(name)) return name;
      f = f['return'];
    }
    return '';
  };
  /** Up the Vue component chain: `name`, or the `<script setup>` file's `__name`. */
  const vueName = (el: Element): string => {
    let c: unknown = Reflect.get(el, '__vueParentComponent');
    for (let hop = 0; hop < HOPS && isRecord(c); hop += 1) {
      const type = c['type'];
      const name = isRecord(type) ? str(type['name']) || str(type['__name']) : '';
      if (telling(name)) return name;
      c = c['parent'];
    }
    return '';
  };
  /** The element's own component, else the icon's inside it: `<SettingsButton><IconButton><Gear/>` names
   *  either way. */
  const codeName = (el: Element): string => {
    const icon = el.querySelector('svg, img');
    return reactName(el) || vueName(el) || (icon === null ? '' : reactName(icon) || vueName(icon));
  };

  document.addEventListener(ASK, (e) => {
    if (!(e.target instanceof Element)) return;
    e.target.dispatchEvent(new CustomEvent(SAY, { detail: codeName(e.target) }));
  }, true);
};
