// What the panel's modules make and find on its page. Text is only ever set as text: a reply can carry a page's words.

export const must = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`panel.html has no #${id}`);
  return el;
};

export const made = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (className !== '') el.className = className;
  if (text !== '') el.textContent = text;
  return el;
};

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
