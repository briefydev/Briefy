// The one process a site module runs in (T8, D3 rung C): a child of the daemon's, under the jail, that imports
// the module a worker wrote and prints one JSON value — `test`'s word on the screen it is shown, or a goal's
// steps — and nothing else. The daemon parses what comes back with the step schema (B7: one door); the module
// never runs in the daemon's own process, reaches no socket, no store, no network. Run as `briefy site-eval
// <module> test|goal <ctx json>`, on bun over the sources and on the compiled binary (T13: no file of this on disk
// there, and no permission model — the jail is the fence); bun strips the module's types itself.
import { pathToFileURL } from 'node:url';

const EXIT_BAD = 2;
/** The three arguments are the last three, whichever way this was started. */
const ARGS = 3;

type Ctx = { readonly goal: string; readonly tree: string };
type Fn = (ctx: Ctx) => unknown;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isFn = (v: unknown): v is Fn => typeof v === 'function';

const refuse = (line: string): never => {
  process.stderr.write(`site-eval: ${line}\n`);
  process.exit(EXIT_BAD);
};

/** The three arguments, or the refusal. */
const asked = (): { readonly file: string; readonly what: string; readonly ctx: Ctx } => {
  const [file, what, ctxJson] = process.argv.slice(-ARGS);
  if (file === undefined || (what !== 'test' && what !== 'goal') || ctxJson === undefined) return refuse('<module> test|goal <ctx json>');
  const ctx: unknown = JSON.parse(ctxJson);
  if (!isRecord(ctx) || typeof ctx['goal'] !== 'string' || typeof ctx['tree'] !== 'string') return refuse('the ctx needs goal and tree');
  return { file, what, ctx: { goal: ctx['goal'], tree: ctx['tree'] } };
};

/** What the module says: `test`'s boolean, or the goal's steps — null for a goal it has not got. */
const answerOf = async (m: unknown, what: string, ctx: Ctx): Promise<unknown> => {
  if (!isRecord(m)) return null;
  if (what === 'test') return isFn(m['test']) ? Boolean(await m['test'](ctx)) : false;
  const goals = m['goals'];
  const fn = isRecord(goals) ? goals[ctx.goal] : undefined;
  return isFn(fn) ? await fn(ctx) : null;
};

const main = async (): Promise<void> => {
  const a = asked();
  const m: unknown = await import(pathToFileURL(a.file).href);
  process.stdout.write(JSON.stringify((await answerOf(m, a.what, a.ctx)) ?? null));
};

void main().catch((e: unknown) => {
  process.stderr.write(`site-eval: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
