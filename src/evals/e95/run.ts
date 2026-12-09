// E95 — adaptive models (T1, D18: "Briefy uses whatever the user has … installs nothing"). `/model`, `/use` and
// `/models` show and select every model the machine actually has — keys, plan logins, the local server's tags,
// any OpenAI-compatible endpoint — and nothing it does not. Gated on the daemon's own reading of the machine:
// with plan chat explicitly enabled every role resolves inside that login; with it off no plan chat is offered.
// The local server stubbed at its own `/api/tags`
// lists both tags on the picker's list and `/models`, and `/use` takes one; `OPENAI_BASE_URL` set makes the key
// an endpoint whose rows say `cost: ?`, and the vendor's priced rows are not offered on it; `/model add` names a
// server while the daemon runs and its models are rows on the same front; a local model is never a rung of the
// supervisor's ladder; and no candidate is ever selected that detection did not find.
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { err } from '../../core/result.js';
import { adaptersFor } from '../../workers/index.js';
import { ADAPTER_IDS, familyOfAdapter, splitIdentity } from '../../workers/adapter.js';
import { detectAuth, setEndpoints, type AuthStatus } from '../../providers/auth.js';
import { EMPTY_CATALOG, setCatalog } from '../../providers/catalog.js';
import { chooseFront } from '../../providers/front.js';
import { candidates, type CandidateContext } from '../../providers/index.js';
import { PLAN_CHAT_NAME } from '../../providers/logins.js';
import { ROLE_LABEL } from '../../core/roles.js';
import { roleRows, ROLES, type RoleInput } from '../../harness/roles.js';
import { refreshDiscovered } from '../../harness/discovery.js';
import type { Booted } from '../../harness/boot.js';
import { tempDir, tempRepo } from '../../workers/fixture.js';
import { caseGroup, held, mustBoot, NO_AUTH, OK_COLUMN, quietWorker, runEval, type Checks } from '../kit.js';
import { said } from '../front-fixture.js';

/** The first vendor's plan adapter and the second's keyed one, off the live list rather than written out (R18). */
const [PLAN = 'codex', , KEYED = 'codex'] = ADAPTER_IDS;
const PLAN_FAMILY = familyOfAdapter(PLAN) ?? PLAN;
const KEYED_FAMILY = familyOfAdapter(KEYED) ?? KEYED;
/** The local family and the endpoint family, as `providers/index.ts` names them. */
const LOCAL = 'ollama';
const COMPAT = 'openai-compat';
const TAGS = ['qwen3:8b', 'gemma4:2b'] as const;
const SERVED = ['m1', 'm2'] as const;
const STUB_KEY = 'sk-e95-stub';
/** Every case in the set. */
const CASE_COUNT = 7;
const OK = 200;
const NOT_FOUND = 404;
/** No tool is ever dispatched here: nothing opens a session. */
const ctx: CandidateContext = { prefix: '', cwd: '/tmp', tools: [], dispatch: () => Promise.resolve(err('e95 dispatches nothing')), planChat: () => true };

/** A plan login and nothing else — the machine most people start on — and the same with the local server present. */
const planOnly: AuthStatus = { ...NO_AUTH, codexLogin: false, sessionLogin: true };
const planAndLocal: AuthStatus = { ...planOnly, ollama: true, ollamaModels: [...TAGS] };

/** The role table exactly as the daemon builds it: the adapters detection gives, the candidates it lists, the
 *  default front it would choose. Nothing configured. */
const rolesOn = (auth: AuthStatus): RoleInput => {
  const fronts = candidates(auth, ctx);
  return { chosen: {}, taskPin: '', repoPin: '', measured: [], adapters: adaptersFor(auth).map((a) => ({ id: a.capability.id, models: a.capability.models })), fronts: fronts.map((c) => c.id), front: chooseFront(fronts)?.candidate.id ?? '' };
};
const inFamily = (id: string, ...names: readonly string[]): boolean => names.includes(splitIdentity(id).adapter);

/** One server answering the local server's `/api/tags` and an endpoint's `/v1/models`, on a free port. */
const stub = (): Promise<{ readonly server: Server; readonly port: number }> =>
  new Promise((resolve) => {
    const server = createServer((req, res) => {
      const body = req.url === '/api/tags' ? { models: TAGS.map((name) => ({ name })) } : req.url === '/v1/models' ? { object: 'list', data: SERVED.map((id) => ({ id, object: 'model', created: 0, owned_by: 'e95' })) } : null;
      res.writeHead(body === null ? NOT_FOUND : OK, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
    });
    server.listen(0, '127.0.0.1', () => {
      const at = server.address();
      resolve({ server, port: typeof at === 'object' && at !== null ? at.port : 0 });
    });
  });

const bootOn = async (auth: AuthStatus): Promise<Booted> => mustBoot({ cwd: await tempRepo(), db: ':memory:', auth, workers: 'cold', adapters: [quietWorker()], preferred: null });
const ids = (b: Booted): readonly string[] => b.front.list().map((f) => f.id);

/** Nothing detection did not find is a row, and nothing not a row can be chosen — read before any probe has run. */
const undetected = async (): Promise<Checks & { readonly ok: boolean }> => {
  setCatalog({ at: 'stale', families: { [`${COMPAT}:gone`]: ['llama-4'] } });
  const bare = candidates({ ...NO_AUTH, ollama: false, ollamaModels: [] }, ctx);
  setCatalog(EMPTY_CATALOG);
  const b = await bootOn(NO_AUTH);
  const ghost = await b.front.select(`${LOCAL}:ghost`);
  const gone = await said(b, `/use ${COMPAT}:gone:llama-4`);
  await b.stop();
  return held([
    [`no local row on a machine with no tags: ${bare.map((c) => c.id).join(' ')}`, !bare.some((c) => c.id.startsWith(`${LOCAL}:`))],
    ['a stale catalog entry for an endpoint nobody has is not a row', !bare.some((c) => c.id.startsWith(`${COMPAT}:`))],
    [`a local model nobody has cannot be selected: ${ghost.ok ? ghost.value : ghost.error}`, !ghost.ok],
    [`nor an endpoint's: ${gone}`, gone.startsWith('no such front')],
  ]);
};

/** Only explicit plan-chat opt-in offers the login as a front; a local server beside it changes no opted-in role (D18). */
const planRoles = (auth: AuthStatus, what: string): Checks & { readonly ok: boolean } => {
  const rows = roleRows(rolesOn(auth));
  const fronts = candidates(auth, ctx).map((c) => c.id);
  const off = candidates(auth, { ...ctx, planChat: () => false });
  return held([
    [`${what}: plan chat off offers no plan front`, !off.some((c) => inFamily(c.id, PLAN_FAMILY))],
    [`${what}: plan chat off uses a local front or has none`, auth.ollama ? inFamily(chooseFront(off)?.candidate.id ?? '', LOCAL) : chooseFront(off) === null],
    [`${what}: every role answers — ${rows.map((r) => `${r.role}=${r.model}`).join(' ')}`, rows.length === ROLES.length && rows.every((r) => r.model !== '')],
    [`${what}: every role is the login's family`, rows.every((r) => inFamily(r.model, PLAN, PLAN_FAMILY))],
    [`${what}: the default front is the login's`, inFamily(chooseFront(candidates(auth, ctx))?.candidate.id ?? '', PLAN_FAMILY)],
    [`${what}: the list is ${fronts.join(' ')}`, auth.ollama ? TAGS.every((t) => fronts.includes(`${LOCAL}:${t}`)) : fronts.every((id) => inFamily(id, PLAN_FAMILY))],
  ]);
};

/** The local server stubbed at its own `/api/tags` with two tags: detection finds both, the picker's list and
 *  `/models` say both, `/use` takes one, and the ladder has neither. */
const localTags = async (port: number): Promise<Checks & { readonly ok: boolean }> => {
  process.env['OLLAMA_HOST'] = `127.0.0.1:${String(port)}`;
  const detected = await detectAuth();
  const b = await bootOn({ ...NO_AUTH, ollama: detected.ollama, ollamaModels: detected.ollamaModels });
  const listed = ids(b);
  const models = await said(b, '/models');
  const used = await said(b, `/use ${LOCAL}:${TAGS[0]}`);
  const rungs = b.front.ladder().map((r) => r.name);
  await b.stop();
  return held([
    [`detection read both tags: ${detected.ollamaModels.join(' ')}`, detected.ollama && TAGS.every((t) => detected.ollamaModels.includes(t))],
    [`/model lists both: ${listed.join(' ')}`, TAGS.every((t) => listed.includes(`${LOCAL}:${t}`))],
    ['the picker says each is on this machine at $0', b.front.list().filter((f) => f.id.startsWith(`${LOCAL}:`)).every((f) => f.quota === 'local' && !f.priced)],
    ['/models lists both at $0', TAGS.every((t) => models.includes(`${LOCAL}:${t} · cost: $0`))],
    [`/use takes one: ${used}`, used === `front: ${TAGS[0]} answers you now` && b.front.candidate === `${LOCAL}:${TAGS[0]}`],
    [`a local model is not a rung: ${rungs.join(' ') || 'no rungs'}`, !rungs.some((r) => r.startsWith(`${LOCAL}:`))],
  ]);
};

/** A role's model on `/models`, as a developer reads it: the model field of the line that names the role. */
const modelOn = (models: string, label: string): string | null => {
  const line = models.split('\n').find((l) => l.startsWith(`${label} `));
  return line === undefined ? null : (line.split(' · ')[0]?.slice(label.length).trim() ?? '');
};
/** The supervisor's model as a developer reads it: its own row where `/models` says one — another model was chosen, or
 *  another answers the structured calls — else Briefy's, which it follows and whose row says so (task row 60). */
const supervisorRow = (models: string): string => modelOn(models, ROLE_LABEL.supervisor) ?? modelOn(models, ROLE_LABEL.front) ?? '';

/** **One truth, not two** (T60 row 2). On the drive of 2026-09-21 the developer typed `/use` on the second
 *  vendor, `/models` answered *supervisor · follows the model you chose*, and the spec calls for the next two
 *  tasks went on opening on the first — the aside followed the role table and the ladder every structured call
 *  climbs had never heard of it. So: whatever is chosen, the row names the rung the next structured call opens
 *  on; and where the choice can answer one at all, the choice *is* that rung. Asked of every candidate this
 *  machine has, because the two halves differ exactly on the ones that cannot (a local model, D18). */
const oneTruth = async (auth: AuthStatus, what: string): Promise<Checks & { readonly ok: boolean }> => {
  const b = await bootOn(auth);
  const enabled = await said(b, '/settings plan-chat on');
  const checks: (readonly [string, boolean])[] = [
    [`${what}: plan chat is explicitly enabled: ${enabled}`, enabled === `${PLAN_CHAT_NAME} on`],
    [`${what}: the enabled plan is listed`, b.front.list().some((c) => inFamily(c.id, PLAN_FAMILY))],
  ];
  for (const c of b.front.list()) {
    await b.front.select(c.id);
    const row = supervisorRow(await said(b, '/models'));
    const rungs = b.front.ladder();
    const head = rungs[0]?.name ?? '—';
    checks.push([`${what}: /use ${c.id} → the row says ${row}, the next structured call opens on ${head}`, row === head]);
    if (rungs.some((r) => r.name === c.id)) checks.push([`${what}: …and it is the choice that answers`, head === c.id]);
  }
  await b.stop();
  return held(checks);
};

/** `OPENAI_BASE_URL` set: the key is the endpoint's, the endpoint is a row, its models say `cost: ?`, and the
 *  vendor's priced rows are not offered on it. The endpoint's list comes through the real door — the SDK on the stub. */
const baseUrl = async (port: number, home: string): Promise<Checks & { readonly ok: boolean }> => {
  const url = `http://127.0.0.1:${String(port)}/v1`;
  const name = `127.0.0.1:${String(port)}`;
  process.env['OPENAI_BASE_URL'] = url;
  process.env['OPENAI_API_KEY'] = STUB_KEY;
  const detected = await detectAuth();
  const b = await bootOn({ ...NO_AUTH, endpoints: detected.endpoints });
  const logged: string[] = [];
  await refreshDiscovered({ auth: { ...NO_AUTH, codexLogin: false, endpoints: detected.endpoints }, bus: b.bus, file: join(home, 'models.json'), log: (l) => logged.push(l) });
  const models = await said(b, '/models');
  const listed = ids(b);
  await b.stop();
  return held([
    [`the base url is an endpoint named by its host, with the key: ${JSON.stringify(detected.endpoints)}`, detected.endpoints.some((e) => e.name === name && e.url === url && e.key === STUB_KEY)],
    [`the key is not the vendor's any more: responsesKey=${detected.responsesKey === null ? 'null' : 'set'}`, detected.responsesKey !== STUB_KEY],
    [`the door answered: ${logged.join('; ') || 'no failure'}`, logged.length === 0],
    [`/models shows the endpoint: ${models.split('\n').find((l) => l.startsWith('endpoint')) ?? 'no endpoint line'}`, models.includes(`endpoint ${name} · ${url}`)],
    ['/models shows its models at cost: ?', SERVED.every((m) => models.includes(`${COMPAT}:${name}:${m} · cost: ?`))],
    [`no priced vendor row rides the endpoint: ${listed.join(' ')}`, !listed.some((id) => id.startsWith(`${KEYED_FAMILY}:`)) && SERVED.every((m) => listed.includes(`${COMPAT}:${name}:${m}`))],
  ]);
};

/** `/model add` while the daemon runs: written, asked now, rows on the same front, and a key nobody set is said. */
const modelAdd = async (port: number): Promise<Checks & { readonly ok: boolean }> => {
  const url = `http://127.0.0.1:${String(port)}/v1`;
  const b = await bootOn(NO_AUTH);
  let discovered = 0;
  // The daemon's event, not a repo's (`discovery.ts`): heard where the socket stream hears it, outside any scope.
  b.bus.forRepo('').subscribe((e) => {
    if (e.type === 'models.discovered') discovered += 1;
  });
  const added = await said(b, `/model add box ${url}`);
  const listed = ids(b);
  const used = await said(b, `/use ${COMPAT}:box:${SERVED[1]}`);
  const unset = await said(b, `/model add paid ${url} BRIEFY_E95_UNSET_KEY`);
  const after = ids(b);
  await b.stop();
  return held([
    [`the answer names what it listed: ${added}`, added.startsWith(`endpoint box added · ${url} · 2 models`)],
    [`its models are rows on the same front: ${listed.filter((id) => id.startsWith(`${COMPAT}:`)).join(' ')}`, SERVED.every((m) => listed.includes(`${COMPAT}:box:${m}`))],
    ['the bus said the list changed once', discovered === 1],
    [`/use takes one: ${used}`, used === `front: ${SERVED[1]} answers you now`],
    [`a key nobody set is said, and nothing is listed for it: ${unset}`, unset.includes('BRIEFY_E95_UNSET_KEY is not set') && !after.some((id) => id.startsWith(`${COMPAT}:paid:`))],
  ]);
};

await runEval<Checks>({
  id: 'e95',
  casesPath: 'src/evals/sets/e95.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: plan chat off → no plan front; explicitly on → every role in it · two stubbed local tags → both listed, one taken · a base url → an endpoint at cost: ? and no priced row on it · /model add → rows now · nothing undetected is ever a row · whatever is chosen, the supervisor row names the rung the next structured call opens on',
  run: async () => {
    const [tags, endpoint] = await Promise.all([stub(), stub()]);
    const home = await tempDir();
    const cases: readonly (readonly [string, () => Promise<Checks & { readonly ok: boolean }> | (Checks & { readonly ok: boolean })])[] = [
      ['e95-undetected', undetected],
      ['e95-plan-only', () => planRoles(planOnly, 'plan only')],
      ['e95-plan-and-local', () => planRoles(planAndLocal, 'plan and local')],
      ['e95-local-tags', () => localTags(tags.port)],
      ['e95-one-truth', () => oneTruth(planAndLocal, 'plan and local')],
      ['e95-base-url', () => baseUrl(endpoint.port, home)],
      ['e95-model-add', () => modelAdd(endpoint.port)],
    ];
    const group = await caseGroup('e95', 'models', cases);
    setEndpoints([]);
    setCatalog(EMPTY_CATALOG);
    tags.server.close();
    endpoint.server.close();
    return [group];
  },
});
