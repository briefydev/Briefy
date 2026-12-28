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
