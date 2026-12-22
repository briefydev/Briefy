// The words (T4, `get_text`): the page's own text without its chrome — no nav, and no header, footer or aside of the
// page's own; one inside the content (an article's title and byline, a note beside its text) is content —
// line by line as a reader would see it, a table's row as its cells, a code block's lines as they are, and the
// one table when the content is one — an open shadow root's words where the host stands, a slot's where the
// slot does (T39). Beside the mirror (`content-mirror.ts`) in the isolated world, answering its own question on
// the same wire; it was the mirror's until T46 put the guards there (R6).
//
// **Injected as a function** (`chrome.scripting.executeScript({ func })`, `pages.ts`): the body is serialised
// and run in the page, so it reaches nothing outside itself; types are erased and free.
import type { Answer } from '../src/browser/protocol.js';

export const installWords = (): void => {
  const MARK = '__briefyWords';
  if (Reflect.has(globalThis, MARK)) return;
  Reflect.set(globalThis, MARK, true);
  const NAV = 'nav, [role="navigation"]';
  /** The page's own chrome, as HTML scopes it: a header, footer or aside inside sectioning content is that content's. */
  const CHROME = `${NAV}, :is(header, footer, aside, [role="banner"], [role="contentinfo"], [role="complementary"]):not(:is(article, section, main, [role="article"], [role="main"]) *)`;
  /** What is never words, drawn or not; `NOISE` adds the screen reader's hidden mark. */
  const DRAWN_NOISE = 'script, style, noscript, template, svg, [hidden]';
  const NOISE = `${DRAWN_NOISE}, [aria-hidden="true"]`;
  const BLOCK = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BR', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'DT', 'DD', 'DL', 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'HR', 'DETAILS', 'SUMMARY', 'FIGURE', 'FIGCAPTION', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'FORM', 'FIELDSET']);
  /** Inline, and a word of its own: two buttons side by side are two words, whatever the markup put between them. */
  const SPACED = new Set(['A', 'BUTTON', 'LABEL', 'INPUT', 'SELECT', 'TEXTAREA', 'IMG', 'TD', 'TH', 'OPTION']);

  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  const cellsOf = (row: Element): string[] => [...row.querySelectorAll('th, td')].map((c) => collapse(c.textContent));
  /** A row is its cells; a code block keeps its own lines. Null for every other element. */
  const wholeLines = (el: Element): readonly string[] | null => {
    if (el.tagName === 'TR') return [cellsOf(el).join(' | ')];
    if (el.tagName === 'PRE') return el.textContent.split('\n').filter((l) => l.trim() !== '').map((l) => l.trimEnd());
    return null;
  };
  /** Google Flights hides its main (`aria-hidden`) while a picker is open outside it — and at times leaves the
   *  main and every dialog hidden while the page is drawn: the words were none, and a goal's look asked again for
   *  8 s after every pick (2026-09-24). So a hidden main is read as what is drawn: the open dialog on screen first,
   *  and the hidden mark not heeded when heeding it leaves no words. */
  const hidden = (el: Element): boolean => el.closest('[aria-hidden="true"], [inert]') !== null;
  const modal = (main: Element | null): Element | null => {
    if (main === null || !hidden(main)) return null;
    return [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].filter((d) => d.checkVisibility()).at(-1) ?? null;
  };
  /** A wrapper with `display: contents` has no box, so `checkVisibility()` says no — but what it wraps is drawn.
   *  LinkedIn wraps every post in one: the feed read as no words at all (2026-09-24). Its children say for themselves. */
  const boxless = (el: Element): boolean => getComputedStyle(el).display === 'contents';
  /** What is rendered under an element: its open shadow root's nodes, else its own — a slot among them
   *  standing for what was put in it, its fallback when nothing was. */
  const under = (el: Element): readonly Node[] => (el.shadowRoot !== null ? [...el.shadowRoot.childNodes] : [...el.childNodes]).flatMap((n) => (n instanceof HTMLSlotElement ? n.assignedNodes({ flatten: true }) : [n]));
  const linesOf = (root: Element, skip: string): string[] => {
    const lines: string[] = [];
    let current = '';
    const flush = (): void => {
      const t = collapse(current);
      if (t !== '') lines.push(t);
      current = '';
    };
    const shown = (node: Node): node is Element => node instanceof Element && !node.matches(skip) && (node.checkVisibility() || boxless(node));
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        current += node.nodeValue ?? '';
        return;
      }
      if (!shown(node)) return;
      const whole = wholeLines(node);
      const block = whole !== null || BLOCK.has(node.tagName);
      /** Where the element starts and ends: a block breaks the line, an inline word keeps a space around it. */
      const edge = (): void => {
        if (block) flush();
        else if (SPACED.has(node.tagName)) current += ' ';
      };
      edge();
      if (whole !== null) lines.push(...whole);
      else for (const child of under(node)) walk(child);
      edge();
    };
    walk(root);
    flush();
    return lines;
  };
  const getText = (): Answer => {
    const main = document.querySelector('main, [role="main"]');
    const root = modal(main) ?? main ?? document.body;
    const chrome = root === document.body ? CHROME : NAV;
    const skip = `${NOISE}, ${chrome}`;
    const heeded = linesOf(root, skip);
    const lines = heeded.length > 0 || !hidden(root) ? heeded : linesOf(root, `${DRAWN_NOISE}, ${chrome}`);
    const tables = [...root.querySelectorAll('table')].filter((t) => !t.matches(skip));
    const table = tables.length === 1 && tables[0] !== undefined ? [...tables[0].querySelectorAll('tr')].map(cellsOf) : null;
    return { of: 'get_text', title: document.title, text: lines.join('\n'), table };
  };

  chrome.runtime.onMessage.addListener((m: unknown, _sender, sendResponse: (a: Answer) => void) => {
    if (typeof m !== 'object' || m === null || !('type' in m) || m.type !== 'get_text') return false;
    sendResponse(getText());
    return false;
  });
};
