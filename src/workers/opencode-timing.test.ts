// How long an OpenCode 1 tab on the user's setup takes to open, on a runner with no login and a stand-in for the model. One case
// a process, named by TIMED_CASE, in a home no other case has. Each start prints OpenCode's log and one line that starts with TIMED.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { request } from 'node:https';
import { text } from 'node:stream/consumers';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { expect, vi } from 'vitest';
import { renderGrid } from '../core/cell.js';
import { attempt } from '../core/result.js';
import { createTerminal } from '../core/vt.js';
import { onPath } from '../providers/cli-bins.js';
import { secretsHidden } from '../providers/keys.js';
import { workerEnv } from './env.js';
import { commitAll, gitIn, standIn, tempDir, tempRepo, until } from './fixture.js';
import { watchHooks } from './hooks.js';
import { needs, onHost } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { opencodeArgs, opencodeHome } from './opencode-room.js';
import { OWN, written } from './own-fixture.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { spawnPty } from './pty.js';
import { roomHome } from './room-home.js';

vi.mock('node:os', async (real) => ({ ...(await real<typeof import('node:os')>()), homedir: () => process.env['HOME'] ?? '' }));

const VERSION = '1.18.33';
const PROVIDER = 'stand-in-for-tests';
/** The longest a start waits for its first hook and its screen. */
const WAIT_MS = 300_000;
const CASE_MS = 1_020_000;
/** OpenCode sends its spans every five seconds. */
const SPANS_MS = 7000;
const SETTLE_MS = 10_000;
const KILLED_AT_MS = 45_000;
const INTO_INSTALL_MS = 1000;
const REGISTRY = 'registry.npmjs.org';
const AUDIT = '/-/npm/v1/security/advisories/bulk';

const spansIn = z.object({ resourceSpans: z.array(z.object({ scopeSpans: z.array(z.object({ spans: z.array(z.object({
  name: z.string(), spanId: z.string(), parentSpanId: z.string().optional(),
  startTimeUnixNano: z.coerce.number(), endTimeUnixNano: z.coerce.number(),
  attributes: z.array(z.object({ key: z.string(), value: z.object({ stringValue: z.string().optional() }) })).default([]),
})) })) })) });
type Span = z.infer<typeof spansIn>['resourceSpans'][number]['scopeSpans'][number]['spans'][number];
const NANOS = 1e6;
const took = (s: Span): number => Math.round((s.endTimeUnixNano - s.startTimeUnixNano) / NANOS);

const urlOf = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const at = server.address();
  if (at === null || typeof at === 'string') throw new Error('no port');
  return `http://127.0.0.1:${String(at.port)}`;
};

/** Hears OpenCode's own spans: its log file does not say when an install or a wait for a lock begins or ends. */
const spansHeard = async () => {
  const spans: Span[] = [];
  const server = createServer((req, res) => {
    void text(req).then((body) => {
      if (req.url === '/v1/traces') spans.push(...spansIn.parse(JSON.parse(body)).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  return { spans, url: await urlOf(server), close: () => { server.close(); } };
};

type Asked = { readonly what: string; readonly from: number; status: number; ms: number | null };
/** npm's registry behind loopback, each request timed: npm's audit and its second tries are in no log or span. */
const registryHeard = async () => {
  const asked: Asked[] = [];
  const server = createServer((req, res) => {
    const one: Asked = { what: `${req.method ?? ''} ${req.url ?? ''}`, from: Date.now(), status: 0, ms: null };
    asked.push(one);
    const up = request({ host: REGISTRY, path: req.url, method: req.method, headers: { ...req.headers, host: REGISTRY, 'accept-encoding': 'identity' } }, (got) => {
      const headers = Object.fromEntries(Object.entries(got.headers).filter(([name]) => name !== 'connection' && name !== 'transfer-encoding'));
      one.status = got.statusCode ?? 0;
      res.writeHead(one.status, headers);
      got.pipe(res);
    });
    up.on('error', () => { res.destroy(); });
    res.on('close', () => { one.ms = Date.now() - one.from; });
    req.pipe(up);
  });
  return { asked, url: `${await urlOf(server)}/`, close: () => { server.close(); } };
};
const npmSaid = (asked: readonly Asked[], began: number): object => {
  const timed = asked.map(({ from, ...one }) => ({ ...one, at: from - began }));
  return {
    requests: asked.length,
    again: timed.filter((one, i) => timed.findIndex(({ what }) => what === one.what) !== i),
    failed: timed.filter(({ status }) => status === 0 || status >= 400),
    audit: timed.filter(({ what }) => what.endsWith(AUDIT)),
    slowest: timed.reduce((most, { ms }) => Math.max(most, ms ?? 0), 0),
  };
};

type Heard = Awaited<ReturnType<typeof spansHeard>>;
type Registry = Awaited<ReturnType<typeof registryHeard>>;
type Home = { readonly file: string; readonly root: string; readonly home: string; readonly facts: string; readonly global: string; readonly heard: Heard; readonly registry: Registry | null };
type Marks = Record<string, number>;
type Start = {
  readonly name: string;
  readonly cwd: string;
  /** The file the user's own plugin writes once its hooks are in place, in a start without Briefy's. */
  readonly theirs?: string;
  /** Whether the tab is to be killed now. */
  readonly kills?: (at: Marks, now: number) => boolean;
};

/** The install locks there are, each by what its owner wrote in it, with the time of its last heartbeat. */
const locksOf = ({ root }: Home): ReadonlyMap<string, number> => {
  const dir = join(root, '.local', 'state', 'opencode', 'locks');
  const each = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.lock')) : [];
  return new Map(each.flatMap((name) => {
    // One let go between the two reads is no lock any more.
    const lock = attempt((): [string, number] => [readFileSync(join(dir, name, 'meta.json'), 'utf8'), statSync(join(dir, name, 'heartbeat')).mtimeMs]);
    return lock.ok ? [lock.value] : [];
  }));
};
const packageIn = (dir: string): boolean => existsSync(join(dir, 'node_modules', '@opencode-ai', 'plugin', 'package.json'));

/** Each install that ended in this start: the folder, when it began, its wait for the lock, and the rest of it. */
const installs = ({ root, heard }: Home, began: number): readonly object[] => heard.spans.filter(({ name }) => name === 'Npm.reify').map((span) => {
  const waits = heard.spans.filter((s) => s.name === 'EffectFlock.acquire' && s.parentSpanId === span.spanId).map(took);
  const lockWait = waits.length === 0 ? null : waits.reduce((sum, ms) => sum + ms, 0);
  const dir = span.attributes.find(({ key }) => key === 'dir')?.value.stringValue;
  return { folder: dir === undefined ? null : relative(root, dir), at: Math.round(span.startTimeUnixNano / NANOS - began), lockWait, install: took(span) - (lockWait ?? 0) };
});

const logOf = ({ root }: Home): Buffer => {
  const path = join(root, '.local', 'share', 'opencode', 'log', 'opencode.log');
  return existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
};
/** Prints a part of the log, a line each, with no credential in it. */
const printLog = (name: string, log: Buffer): void => {
  for (const line of secretsHidden(log.toString('utf8')).split('\n')) if (line !== '') process.stdout.write(`LOG ${name} | ${line}\n`);
};

const terminal = (h: Home, { cwd, theirs }: Start) => {
  const size = { cols: 120, rows: 40 }, screen = createTerminal(size);
  let drew = false;
  const tab = spawnPty({
    file: h.file, cwd, jail: unjailed(), size, onExit: () => undefined,
    args: opencodeArgs({ session: '', resume: false, cli: { file: h.file, version: VERSION, note: '' } }),
    env: {
      ...workerEnv(), ...ROOM_TERMINAL, ...(theirs === undefined ? opencodeHome({ home: h.home, facts: h.facts, cwd, own: OWN }) : {}),
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_LOG_LEVEL: 'DEBUG', OTEL_EXPORTER_OTLP_ENDPOINT: h.heard.url,
    },
    onData: (bytes) => { drew = true; screen.write(bytes); },
  });
  return { tab, drew: () => drew, open: () => renderGrid(screen.grid()).some((line) => line.includes(PROVIDER)) };
};

/** One start of a tab, up to its hook and its screen or to where it is killed. */
const timed = async (h: Home, start: Start): Promise<Marks> => {
  const old = locksOf(h), logged = logOf(h).length, began = Date.now(), at: Marks = {};
  const beat = Math.max(...old.values());
  // eslint-disable-next-line no-restricted-syntax -- The time is what this file is run for, and no assertion reads it.
  const now = (): number => Date.now() - began;
  const mark = (seen: Readonly<Record<string, boolean>>): void => { for (const [what, is] of Object.entries(seen)) if (is) at[what] ??= now(); };
  h.heard.spans.length = 0;
  if (h.registry !== null) h.registry.asked.length = 0;
  const watch = watchHooks(h.facts, (hook) => { mark({ hook: hook.hook_event_name === 'SessionStart' }); return Promise.resolve(null); }, 'pass');
  const { tab, drew, open } = terminal(h, start);
  try {
    if (!tab.ok) throw new Error(tab.error);
    const came = await until(() => {
      const locks = locksOf(h);
      mark({
        firstByte: drew(), screen: open(), hook: start.theirs !== undefined && existsSync(start.theirs),
        lock: [...locks.keys()].some((lock) => !old.has(lock)),
        oldLockGone: old.size > 0 && ![...old.keys()].some((lock) => locks.has(lock)),
      });
      return start.kills === undefined ? at['hook'] !== undefined && at['screen'] !== undefined : start.kills(at, now());
    }, WAIT_MS);
    mark({ gaveUp: !came });
    if (start.kills === undefined) {
      await until(() => locksOf(h).size === 0, SETTLE_MS);
      await until(() => false, SPANS_MS);
    }
  } finally {
    if (tab.ok) await tab.value.kill();
    mark({ ended: true });
    watch.close();
  }
  const project = join(start.cwd, '.opencode');
  printLog(start.name, logOf(h).subarray(logged));
  process.stdout.write(`TIMED ${JSON.stringify({
    case: process.env['TIMED_CASE'], run: process.env['TIMED_RUN'], system: process.platform, start: start.name, ...at,
    oldLockAge: old.size === 0 ? null : Math.round(began - beat), locksLeft: locksOf(h).size,
    installs: installs(h, began),
    package: { global: packageIn(h.global), checkout: existsSync(project) ? packageIn(project) : null },
    npm: h.registry === null ? null : npmSaid(h.registry.asked, began),
  })}\n`);
  return at;
};

/** A new checkout of a repository whose commit holds these files under `.opencode`. */
const checkouts = async (h: Home, files: Readonly<Record<string, string>>): Promise<(name: string) => string> => {
  const repo = await tempRepo(join(h.root, 'repository'));
  written(join(repo, '.opencode'), files);
  commitAll(repo, 'config');
  return (name) => { const cwd = join(h.root, name); gitIn(repo, ['worktree', 'add', '-q', '--detach', cwd]); return cwd; };
};
const CONFIG = { 'opencode.json': '{ "instructions": [] }\n' };

const plain = (h: Home): Promise<string> => tempRepo(join(h.root, 'checkout'));
/** The global folder ready, then two new checkouts of one repository, the second after the first one's install. */
const twoCheckouts = async (h: Home, files: () => Readonly<Record<string, string>>): Promise<readonly Marks[]> => {
  const ready = await timed(h, { name: 'the global folder made ready', cwd: await plain(h) });
  const cut = await checkouts(h, files());
  return [ready, await timed(h, { name: 'first new checkout', cwd: cut('first') }), await timed(h, { name: 'second new checkout', cwd: cut('second') })];
};
/** A cold start killed as `kills` says, and the next one at once. */
const killed = async (h: Home, kills: NonNullable<Start['kills']>): Promise<readonly Marks[]> => {
  const cwd = await plain(h);
  await timed(h, { name: 'killed', cwd, kills });
  return [await timed(h, { name: 'opened again at once', cwd })];
};

/** Each case, and the starts of it that are to reach a hook. */
const CASES: Readonly<Record<string, (h: Home) => Promise<readonly Marks[]>>> = {
  'cold': async (h) => [await timed(h, { name: 'cold', cwd: await plain(h) })],
  'checkout-config': (h) => twoCheckouts(h, () => CONFIG),
  'checkout-package': (h) => twoCheckouts(h, () => ({ ...CONFIG, 'package.json': readFileSync(join(h.global, 'package.json'), 'utf8') })),
  'plain': async (h) => {
    const theirs = join(h.root, 'theirs-ran');
    written(h.global, { 'plugins/theirs.js': `import { writeFileSync } from 'node:fs';\nexport const Theirs = async () => ({ config: async () => { writeFileSync(${JSON.stringify(theirs)}, ''); } });\n` });
    return [await timed(h, { name: 'plain', cwd: await plain(h), theirs })];
  },
  'killed-at-45s': (h) => killed(h, (_at, now) => now >= KILLED_AT_MS),
  'killed-in-install': (h) => killed(h, ({ lock }, now) => lock !== undefined && now - lock >= INTO_INSTALL_MS),
  'npm-requests': async (h) => [await timed(h, { name: 'cold, npm through loopback', cwd: await plain(h) })],
};

onHost('says how long an OpenCode 1 tab takes to open (timing)', { timeout: CASE_MS }, async (ctx) => {
  const file = onPath(`opencode-${VERSION}`), named = process.env['TIMED_CASE'] ?? '', run = CASES[named];
  needs(ctx, { [`opencode ${VERSION} on the PATH as opencode-${VERSION}`]: file !== null, 'a case of this file in TIMED_CASE': run !== undefined });
  if (file === null || run === undefined) return;
  const root = realpathSync(await tempDir()), global = join(root, '.config', 'opencode');
  vi.stubEnv('HOME', root);
  for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(name, undefined);
  const model = await standIn(() => ({ status: 200, type: 'application/json', body: '{}' })), heard = await spansHeard();
  const registry = named === 'npm-requests' ? await registryHeard() : null;
  const stand = { name: PROVIDER, npm: '@ai-sdk/openai-compatible', options: { baseURL: `${model.url}/v1`, apiKey: 'unused' }, models: { model: { name: 'model' } } };
  written(global, { 'opencode.json': JSON.stringify({ model: 'stand/model', enabled_providers: ['stand'], provider: { stand } }) });
  if (registry !== null) writeFileSync(join(root, '.npmrc'), `registry=${registry.url}\n`);
  try {
    const starts = await run({ file, root, global, heard, registry, ...roomHome({ vendorHome: join(root, 'home'), workerId: '' }) });
    for (const at of starts) expect(Object.keys(at)).toEqual(expect.arrayContaining(['hook', 'screen']));
  } finally {
    model.close();
    heard.close();
    registry?.close();
    vi.unstubAllEnvs();
  }
});
