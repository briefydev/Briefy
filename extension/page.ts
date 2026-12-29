// What the extension's pages make and find on them. Text is only ever set as text: a reply can carry a page's words.

export const must = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`the page has no #${id}`);
  return el;
};

export const made = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (className !== '') el.className = className;
  if (text !== '') el.textContent = text;
  return el;
};

export const TICK = 'M5 12l5 5 9-10';
const SVG = 'http://www.w3.org/2000/svg';
/** A line drawing by its path, in the colour of the text beside it. */
export const glyph = (d: string, name = ''): SVGElement => {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('class', `glyph ${name}`.trim());
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.ariaHidden = 'true';
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
};

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A button that copies a command and says so. */
export const copies = (button: HTMLElement, command: HTMLElement): void => {
  button.addEventListener('click', () => {
    navigator.clipboard.writeText(command.textContent).then(
      () => { button.textContent = 'Copied'; },
      // Selected, so the keyboard's own copy takes it.
      () => { getSelection()?.selectAllChildren(command); },
    );
  });
};
