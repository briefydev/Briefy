// **Done means it works, even with no tests** (the owner's plan, 2026-10-14, step 5 S4; `BRIEFY_BEHAVIOUR=1`, a bench arm
// until the ladder measures it). A repo with no checks let a page through on its commit and its own word — "ungated · no
// checks — commit and summary are the gate": #186's list app, and the baseline's page that said done. Where the work is
// a page — an `index.html` at the root — the verifier now has it served from the worktree, read-only on loopback, and
// tried against the task's own words in the browser, the way a run task's test is (`browse-run.ts`). Full-auto only
// (`workers/browsers.ts`): the browser is then Briefy's own, headless, and asks nobody. The first time a line fails it
// refuses, so the builder hears it once with the reason; after that it is a warning.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import type { Goals } from '../browser/goals.js';
import { parseBriefLine } from '../core/intent.js';
import type { Check } from './verify.js';

const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const NOT_FOUND = 404;
const OK = 200;
const WARNING = 'warning: ';
const PAGE = 'index.html';

/** A folder on a loopback port, read-only: a path that climbs out of it, or anything missing, is a 404. */
export const servedStatic = (root: string): Promise<{ readonly url: string; readonly stop: () => void }> =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'));
      const file = join(root, path.endsWith('/') ? `${path}${PAGE}` : path);
      const answer = (body: Buffer | null): void => {
        if (body === null) res.writeHead(NOT_FOUND).end();
        else res.writeHead(OK, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
      };
      if (!file.startsWith(root)) answer(null);
      else readFile(file).then(answer, () => { answer(null); });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({ url: `http://127.0.0.1:${String(port)}/${PAGE}`, stop: () => { server.close(); } });
    });
  });

const warned = (name: string, fault: string): Check => ({ name, ok: true, warning: true, evidence: `${WARNING}${fault}` });

/** What the page is asked to do: the task's own line and what it says counts as done — never the rest of the spec. */
const askedOf = (brief: string): string => {
  const { task, doneWhen } = parseBriefLine(brief);
  const first = task.split('\n')[0] ?? '';
  return doneWhen.length === 0 ? first : `${first}; done when: ${doneWhen.join('; ')}`;
};

/** Whether there is a page here to look at: the arm is on and the work is a page. */
export const pageToLook = (cwd: string): boolean => process.env['BRIEFY_BEHAVIOUR'] === '1' && existsSync(join(cwd, PAGE));

/** The page's checks: one per finding, refusing the first time (`first`) and warning after; none where the work is no
 *  page or the arm is off. */
export const pageLook = async (o: { readonly goals: Goals | null; readonly cwd: string; readonly brief: string; readonly first: boolean }): Promise<readonly Check[]> => {
  if (!pageToLook(o.cwd)) return [];
  if (o.goals === null) return [warned('page', 'no browser on this daemon — the page was not looked at')];
  const page = await servedStatic(o.cwd);
  try {
    const done = await o.goals.do(`check the page at ${page.url} does this: ${askedOf(o.brief)}`, page.url);
    if (!done.ok) return [warned('page', done.error)];
    return done.value.findings.map((f) => {
      const name = `page: ${f.check}`;
      if (f.ok) return { name, ok: true, evidence: 'holds' };
      return o.first ? { name, ok: false, evidence: f.why ?? done.value.line } : warned(name, f.why ?? done.value.line);
    });
  } finally {
    page.stop();
  }
};

/** Nothing of the repo's vouches (`ungated`): where the work is a page, the browser does (`verify.ts verifyWorktree`). */
export const lookedAt = (said: Check, browse?: () => Promise<readonly Check[]>): Promise<readonly Check[]> => (said.ungated === true && browse !== undefined ? browse() : Promise.resolve([]));
