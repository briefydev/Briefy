const page = (title: string, body: string, script = ''): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>[hidden]{display:none}</style></head><body>${body}<script>window.counts = { adds: 0, saves: 0, clicks: 0 };${script}</script></body></html>`;

/** A page of a fixture app: its title, its body, its script, with the counts every page keeps. */
export const fixturePage = page;
