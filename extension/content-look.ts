// The describing tree (T6, row 1) and the code names (row 2), beside the mirror in the isolated world: what a
// person *sees* of an element, read off the page's own styles and boxes with no picture — its colour in one
// word, its kind, its place against the viewport and the landmarks it sits in, and the nearest text on its row
// or column — and, for an element the page gives no name, the name the app's own code left on it: a test id, an
// svg title, an icon set's class, or the component that rendered it, asked of the page's own world
// (`content-code.ts`) through one synchronous DOM event, since the isolated world sees no expando. The text
// around an element and the landmark it sits in are read on the composed walk (T39, `content-tree.ts`), so a
// field inside a web component has its neighbours and its dialog like any other. The mirror
// (`content-mirror.ts`) reads both through the mark this leaves; nothing here is a step, only words.
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.
import type { LookWords } from '../src/browser/protocol.js';
import type { TreeMark } from './content-tree.js';

/** What the mirror reads off the mark: the look of an element, and its code name or ''. */
export type LookMark = { readonly lookOf: (el: Element, name: string) => LookWords; readonly codeNameOf: (el: Element) => string };

export const installLook = (): void => {
  const MARK = '__briefyLook';
  if (Reflect.has(globalThis, MARK)) return;
  const TREE_MARK = '__briefyTree';
  const NEAR_MAX_PX = 240;
  const NEAR_CHARS = 40;
  const NAME_CHARS = 40;
  const HALF = 2;
  const THIRD = 3;
  /** A checkbox drawn this much wider than tall is a switch. */
  const SWITCH_RATIO = 1.5;
  /** A nav or aside this much taller than wide, hugging an edge, is a sidebar. */
  const SIDEBAR_RATIO = 2;
  const RGB_MAX = 255;
  const HUE_MAX = 360;
  const SEXTANTS = 6;
  /** Where each colour's word ends on the hue wheel, in degrees. */
  const RED_TO = 15;
  const ORANGE_TO = 45;
  const YELLOW_TO = 70;
  const GREEN_TO = 170;
  const BLUE_TO = 255;
  const PURPLE_TO = 290;
  const PINK_TO = 345;
  const ALPHA_MIN = 0.1;
  /** The hue wheel in words: a colour is the first word whose degree it is under. */
  const HUES: readonly (readonly [number, string])[] = [[RED_TO, 'red'], [ORANGE_TO, 'orange'], [YELLOW_TO, 'yellow'], [GREEN_TO, 'green'], [BLUE_TO, 'blue'], [PURPLE_TO, 'purple'], [PINK_TO, 'pink'], [HUE_MAX, 'red']];
  const LIGHT_WHITE = 0.93;
  const LIGHT_BLACK = 0.12;
  const SAT_GREY = 0.15;
  const NOISE = 'script, style, noscript, template, svg, [aria-hidden="true"], [hidden]';
  const CONTROL = 'input, select, textarea, button, [role="button"], [contenteditable]';
  const LANDMARK = 'header, footer, nav, aside, dialog, [role="banner"], [role="contentinfo"], [role="navigation"], [role="complementary"], [role="dialog"]';
  const DROPDOWN = 'select, [role="combobox"], [role="listbox"], [aria-haspopup="listbox"], [aria-haspopup="menu"], [aria-haspopup="true"], button[aria-expanded], [role="button"][aria-expanded]';
  const TEXTUAL = 'textarea, [contenteditable], input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="search"], input[type="url"], input[type="tel"], input[type="number"]';
  const GENERIC = new Set(['button', 'btn', 'icon', 'link', 'toggle', 'switch', 'component', 'wrapper']);
  const ICON_CLASS = /^(?:lucide|fa[srlbd]?|bi|ri|mdi|pi|codicon|octicon|tabler-icon|icon|ti|heroicon|material-symbols|feather)-(.+?)(?:-(?:line|fill|solid|outline|regular|o))?$/u;
  const ICON_NOISE = /^(?:lg|xs|sm|xl|\dx|fw|spin|pulse|inline|solid|outline|regular)$/u;
  const DATA_NAMES = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-icon', 'data-name', 'data-tooltip', 'data-tip', 'data-title'];

  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
  /** The tree script's mark (T39): the composed walk, in every page before this script is; read as the shape wanted. */
  const treeCall = (key: string, args: readonly unknown[]): unknown => {
    const t: unknown = Reflect.get(globalThis, TREE_MARK);
    const fn: unknown = typeof t === 'object' && t !== null ? Reflect.get(t, key) : undefined;
    return typeof fn === 'function' ? Reflect.apply(fn, t, args) : undefined;
  };
  const tree: Pick<TreeMark, 'each' | 'parentOf'> = { each: (root, on) => { treeCall('each', [root, on]); }, parentOf: (el) => { const p: unknown = treeCall('parentOf', [el]); return p instanceof Element ? p : null; } };

  // --- colour -------------------------------------------------------------------------------------------------
  type Rgba = { readonly r: number; readonly g: number; readonly b: number; readonly a: number };
  const rgbaOf = (css: string): Rgba | null => {
    const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?/u.exec(css);
    return m === null ? null : { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  /** The colour word: white, black or grey by lightness and saturation, else the hue's word. */
  const wordOf = ({ r, g, b }: Rgba): string => {
    const [rn, gn, bn] = [r / RGB_MAX, g / RGB_MAX, b / RGB_MAX];
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / HALF;
    const d = max - min;
    const s = d === 0 ? 0 : d / (1 - Math.abs(HALF * l - 1));
    if (l > LIGHT_WHITE) return 'white';
    if (l < LIGHT_BLACK) return 'black';
    if (s < SAT_GREY) return 'grey';
    const sextant = max === rn ? ((gn - bn) / d) % SEXTANTS : max === gn ? (bn - rn) / d + SEXTANTS / THIRD : (rn - gn) / d + (SEXTANTS * HALF) / THIRD;
    const deg = (sextant * (HUE_MAX / SEXTANTS) + HUE_MAX) % HUE_MAX;
    return HUES.find(([to]) => deg < to)?.[1] ?? 'grey';
  };
  /** The element's colour as a person sees it: its background when it has one, else its border, else its ink. */
  const colourOf = (el: Element): string => {
    const cs = getComputedStyle(el);
    const bg = rgbaOf(cs.backgroundColor);
    if (bg !== null && bg.a >= ALPHA_MIN) return wordOf(bg);
    const border = rgbaOf(cs.borderTopColor);
    if (border !== null && border.a >= ALPHA_MIN && parseFloat(cs.borderTopWidth) > 0) return wordOf(border);
    const ink = rgbaOf(cs.color);
    return ink === null ? 'grey' : wordOf(ink);
  };

  // --- kind ---------------------------------------------------------------------------------------------------
  const hasWords = (el: Element): boolean => collapse(el.textContent).length > 0;
  const isIcon = (el: Element): boolean => {
    if (el.matches('svg, img')) return true;
    const kids = [...el.children].filter((c) => !c.matches(NOISE) || c.matches('svg'));
    return !hasWords(el) && kids.length === 1 && (kids[0]?.matches('svg, img, i, span:empty') ?? false);
  };
  const isSwitch = (el: Element): boolean => {
    if (el.getAttribute('role') === 'switch') return true;
    if (!(el instanceof HTMLInputElement) || el.type !== 'checkbox') return false;
    const r = el.getBoundingClientRect();
    return r.width > r.height * SWITCH_RATIO;
  };
  const kindOf = (el: Element): string => {
    if (isSwitch(el)) return 'toggle';
    if (el.matches(DROPDOWN)) return 'dropdown';
    if (el.matches(TEXTUAL)) return 'input';
    if (isIcon(el)) return 'icon';
    if (el.matches('a[href], [role="link"]')) return 'link';
    if (el.matches('button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]')) return 'button';
    return el.getAttribute('role') ?? el.tagName.toLowerCase();
  };

  // --- place --------------------------------------------------------------------------------------------------
  /** A landmark in one word: what it is called, or what its shape makes it — a tall nav is a sidebar. */
  const LANDMARK_WORD: Readonly<Record<string, string>> = { header: 'header', banner: 'header', footer: 'footer', contentinfo: 'footer', dialog: 'dialog', alertdialog: 'dialog', aside: 'sidebar', complementary: 'sidebar' };
  const landmarkWord = (lm: Element): string => {
    const said = LANDMARK_WORD[lm.getAttribute('role') ?? ''] ?? LANDMARK_WORD[lm.tagName.toLowerCase()];
    if (said !== undefined) return said;
    const r = lm.getBoundingClientRect();
    return r.height > r.width * SIDEBAR_RATIO ? 'sidebar' : 'nav';
  };
  const regionOf = (r: DOMRect): string => {
    const cx = r.x + r.width / HALF;
    const cy = r.y + r.height / HALF;
    if (cy > innerHeight) return 'below';
    if (cy < 0) return 'above';
    const row = cy < innerHeight / THIRD ? 'top' : cy > (innerHeight * HALF) / THIRD ? 'bottom' : '';
    const col = cx < innerWidth / THIRD ? 'left' : cx > (innerWidth * HALF) / THIRD ? 'right' : '';
    return row === '' && col === '' ? 'centre' : [row, col].filter((w) => w !== '').join('-');
  };
  /** The nearest landmark above the element, shadow roots crossed. */
  const landmarkOf = (el: Element): Element | null => {
    for (let up = tree.parentOf(el); up !== null; up = tree.parentOf(up)) if (up.matches(LANDMARK)) return up;
    return null;
  };
  const placeOf = (el: Element): string => {
    const lm = landmarkOf(el);
    return [lm === null ? '' : landmarkWord(lm), regionOf(el.getBoundingClientRect())].filter((w) => w !== '').join(' ');
  };

  // --- near ---------------------------------------------------------------------------------------------------
  /** Plain numbers: a rectangle of the browser's answers each of its sides by a call, and they are read for every row. */
  type Sides = { readonly x: number; readonly y: number; readonly right: number; readonly bottom: number; readonly width: number; readonly height: number };
  const sidesOf = (el: Element): Sides => { const { x, y, right, bottom, width, height } = el.getBoundingClientRect(); return { x, y, right, bottom, width, height }; };
  type Leaf = { readonly el: Element; readonly text: string; readonly said: string; readonly r: Sides };
  /** The page's texts and where they stand, for the one reading under way: the next may follow an act at once. */
  let leaves: readonly Leaf[] | null = null;
  /** The element's own words: its text nodes, not its children's. */
  const ownWords = (el: Element): string => collapse([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.nodeValue ?? '').join(' '));
  const shown = (el: Element): boolean => el instanceof HTMLElement && el.checkVisibility();
  const index = (): readonly Leaf[] => {
    if (leaves !== null) return leaves;
    const out: Leaf[] = [];
    tree.each(document.body, (el) => {
      if (el.matches(NOISE) || el.matches(CONTROL) || !shown(el)) return;
      const text = ownWords(el);
      if (text !== '') out.push({ el, text: cut(text, NEAR_CHARS), said: cut(text, NEAR_CHARS).toLowerCase(), r: sidesOf(el) });
    });
    leaves = out;
    // A reading runs in one go, so the list is gone before anything else on the page runs.
    void Promise.resolve().then(() => { leaves = null; });
    return out;
  };
  const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.min(a1, b1) - Math.max(a0, b0);
  const gap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
  /** The nearest text on the element's row — else its column — within reach, and not the element's own name. */
  const nearOf = (el: Element, name: string): string => {
    const r = sidesOf(el);
    const want = name.toLowerCase();
    // Asked only of a text that would be the nearest: a long page has thousands of them for each of its rows.
    const isOther = (l: Leaf): boolean => l.said !== want && !el.contains(l.el) && !l.el.contains(el);
    const along = (axis: 'row' | 'column'): Leaf | null => {
      let best: Leaf | null = null;
      let bestGap = NEAR_MAX_PX;
      for (const l of index()) {
        const aligned = axis === 'row' ? overlap(r.y, r.bottom, l.r.y, l.r.bottom) >= Math.min(r.height, l.r.height) / HALF : overlap(r.x, r.right, l.r.x, l.r.right) >= Math.min(r.width, l.r.width) / HALF;
        const g = axis === 'row' ? gap(r.x, r.right, l.r.x, l.r.right) : gap(r.y, r.bottom, l.r.y, l.r.bottom);
        if (aligned && g < bestGap && isOther(l)) {
          best = l;
          bestGap = g;
        }
      }
      return best;
    };
    return (along('row') ?? along('column'))?.text ?? '';
  };

  const lookOf = (el: Element, name: string): LookWords => ({ colour: colourOf(el), kind: kindOf(el), place: placeOf(el), near: nearOf(el, name) });

  // --- code names ---------------------------------------------------------------------------------------------
  /** `SettingsButton`, `settings-button`, `settings_button` → `settings`: words, lower, the generic tail dropped. */
  const humanized = (raw: string): string => {
    const words = raw.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[-_./#]+/gu, ' ').toLowerCase().split(' ').filter((w) => w !== '');
    const kept = words.length > 1 && GENERIC.has(words.at(-1) ?? '') ? words.slice(0, -1) : words;
    return cut(kept.join(' '), NAME_CHARS);
  };
  const fromData = (el: Element): string => DATA_NAMES.map((a) => el.getAttribute(a) ?? el.querySelector(`[${a}]`)?.getAttribute(a) ?? '').find((v) => v !== '') ?? '';
  const fromSvg = (el: Element): string => {
    const svg = el.matches('svg') ? el : el.querySelector('svg');
    if (svg === null) return '';
    const title = collapse(svg.querySelector('title')?.textContent ?? '');
    if (title !== '') return title;
    const href = svg.querySelector('use')?.getAttribute('href') ?? svg.querySelector('use')?.getAttribute('xlink:href') ?? '';
    return href.replace(/^.*#/u, '').replace(/^(?:icon|i)-/u, '');
  };
  const fromClasses = (el: Element): string => {
    for (const node of [el, ...el.querySelectorAll('svg, i, span')]) {
      for (const c of node.classList) {
        const m = ICON_CLASS.exec(c);
        if (m?.[1] !== undefined && !ICON_NOISE.test(m[1])) return m[1];
      }
    }
    return '';
  };
  /** The page's own world asked, synchronously: `content-code.ts` answers on the element with the component's
   *  name, or ''. A string detail crosses the worlds; an object would not. */
  let said = '';
  document.addEventListener('briefy:codename:is', (e) => {
    said = e instanceof CustomEvent && typeof e.detail === 'string' ? e.detail : '';
  }, true);
  const fromPage = (el: Element): string => {
    said = '';
    el.dispatchEvent(new CustomEvent('briefy:codename'));
    return said;
  };
  const codeNameOf = (el: Element): string => {
    const raw = [fromData(el), fromSvg(el), fromClasses(el), fromPage(el)].find((v) => v !== '') ?? '';
    return raw === '' ? '' : humanized(raw);
  };

  const mark: LookMark = { lookOf, codeNameOf };
  Reflect.set(globalThis, MARK, mark);
};
