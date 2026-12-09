// A fixture app on a loopback port, served by node itself so an eval owns every byte (E97, E98, E100): the
// pages by path, an alias for the paths a single-page app answers with one document, and the API routes a page
// fetches — each a fixed JSON after its delay, or a function of the request an eval can change its mind in.
// A page can set a cookie, and an API can ask for it: what a replay made as the user has to carry (T8). One
// server for every browser eval (R7).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

const OK = 200;
const NOT_FOUND = 404;

export type Fixture = { readonly origin: string; readonly close: () => Promise<void> };

/** What an API answers: the fixed JSON after `ms`, or whatever the function says of the request now. */
type Api = { readonly ms: number; readonly body: unknown } | ((req: { readonly cookie: string; /** The query string, read (E152: a search answered by its words). */ readonly query: URLSearchParams }) => { readonly status: number; readonly body: unknown });

export type AppFixture = {
  /** A page's document: fixed, or as the eval has it now. */
  readonly routes: Readonly<Record<string, string | (() => string)>>;
  /** The single-page app's root: every path under it is answered with that one document. */
  readonly spa?: string;
  readonly apis?: Readonly<Record<string, Api>>;
  /** A cookie every page sets, as a `Set-Cookie` header value — or only the page at `cookiePath` (E104: a
   *  login page sets it, the rest carry it). */
  readonly cookie?: string;
  readonly cookiePath?: string;
  /** The port to bind, when an eval needs a known one (E104: a run task's 5173); a free one otherwise. */
  readonly port?: number;
};

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

const answerApi = (req: IncomingMessage, res: ServerResponse, api: Api): void => {
  if (typeof api === 'function') {
    const said = api({ cookie: req.headers.cookie ?? '', query: new URL(req.url ?? '/', 'http://fixture').searchParams });
    json(res, said.status, said.body);
    return;
  }
  setTimeout(() => {
    json(res, OK, api.body);
  }, api.ms);
};

/** A server bound to a free loopback port, and the port it got: what every fixture server here does first. */
export const listening = (server: Server, port = 0): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const at = server.address();
      resolve(typeof at === 'object' && at !== null ? at.port : 0);
    });
  });

/** A page by its path: the document, with the cookie where the page sets one. */
const answerPage = (app: AppFixture, path: string, res: ServerResponse): void => {
  const route = app.routes[app.spa !== undefined && path.startsWith(app.spa) ? app.spa : path];
  const html = typeof route === 'function' ? route() : route;
  if (html === undefined) {
    res.writeHead(NOT_FOUND, { 'content-type': 'text/plain' }).end('no such page');
    return;
  }
  const sets = app.cookie !== undefined && (app.cookiePath === undefined || app.cookiePath === path);
  res.writeHead(OK, { 'content-type': 'text/html; charset=utf-8', ...(sets ? { 'set-cookie': app.cookie } : {}) }).end(html);
};

export const serveApp = (app: AppFixture): Promise<Fixture> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const api = app.apis?.[path];
      if (api !== undefined) answerApi(req, res, api);
      else answerPage(app, path, res);
    });
    listening(server, app.port).then((port) => {
      resolve({ origin: `http://127.0.0.1:${String(port)}`, close: () => new Promise((done) => server.close(() => { done(); })) });
    }, reject);
  });
