// The codex thread with nothing to reach (B7): the planner's and the answerer's aside. Its CLI turns tools off
// only by config, so the config is read from the CLI itself — every feature it has on goes off but the two that
// only shape the wire, and every MCP server the person's config names is turned off by name. An allowlist: a
// feature the next release ships on by default is off here without a line changing. What no feature lists — the
// catalog's tools, the mode question, the words about a sandbox — is taken back as `codex-alone.ts` says (S147,
// 2026-11-16). Nor are skills: the thread lists none, and reads only one its turn names.
import { execFile } from 'node:child_process';
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { isObject, recordOf } from '../core/schema.js';
import type { AppServer } from './codex-app.js';
import { catalogAlone, catalogWithout, LISTS_NOTHING, NO_QUESTION, type CatalogTool, type ModelCatalog } from './codex-alone.js';
import { liveCodex } from './discover.js';
import { codexHome } from './login-homes.js';

/** What stays on: neither is a tool. */
const KEPT = new Set(['fast_mode', 'enable_request_compression']);
const LIST_MS = 15_000;
type Off = Readonly<Record<string, false>>;

/** The worktree as Codex spells it, untrusted: as given, and as the kernel resolves it. Shared by rooms and native
 *  threads: writable native threads otherwise persist implicit trust and reload project-local host settings. */
export const untrusted = (cwd: string): Readonly<Record<string, { readonly trust_level: string }>> => {
  const real = attempt(() => realpathSync(cwd));
  return Object.fromEntries([...new Set([cwd, ...(real.ok ? [real.value] : [])])].map((dir) => [dir, { trust_level: 'untrusted' }]));
};

/** `codex features list`: `name  stage  on`, one per line — a stage may be two words ("under development"); a
 *  removed feature is not ours to set. `named`: `all` names the ones listed off as well, where a config may turn one on. */
export const featuresOff = (listing: string, o: { readonly named: 'on' | 'all' } = { named: 'on' }): Off =>
  Object.fromEntries(
    listing.split('\n').flatMap((l) => {
      const words = l.trim().split(/\s+/);
      const name = words[0] ?? '';
      const listed = words.at(-1) === 'true' || (o.named === 'all' && words.at(-1) === 'false' && !words.includes('deprecated'));
      return listed && !words.includes('removed') && !KEPT.has(name) ? [[name, false]] : [];
    }),
  );

/** The person's MCP servers, each turned off: `-c mcp_servers={}` merges into the table and takes nothing off,
 *  and a name the config lacks fails the CLI's boot (measured 2026-09-24, CLI 0.154.0). null when one cannot be
 *  named on `-c` — a dotted name, an inline table — and then nothing is opened. A line's indent is its own (row 41):
 *  `^\s*` read on from every line start, and a config of blank lines cost the square of them. */
export const serversOff = (toml: string): Readonly<Record<string, { readonly enabled: false }>> | null => {
  if (/^[^\S\n\r\u2028\u2029]*mcp_servers\s*=/m.test(toml)) return null;
  const off: Record<string, { readonly enabled: false }> = {};
  for (const [, raw = ''] of toml.matchAll(/^[^\S\n\r\u2028\u2029]*\[\s*mcp_servers\.([^\]]+)\]/gm)) {
    const name = /^"([^".]+)"/.exec(raw)?.[1] ?? /^[\w-]+/.exec(raw)?.[0];
    if (name === undefined) return null;
    off[name] = { enabled: false };
  }
  return off;
};

const ownConfig = (): string => {
  try {
    return readFileSync(join(codexHome(), 'config.toml'), 'utf8');
  } catch {
    return '';
  }
};

/** The CLI the thread runs (`cli-bins.ts`), asked once per binary as it stands on disk: the developer's own CLI can be
 *  updated in place under a running daemon (task row 63 runs it, where it is the newer), and a feature the new one turns
 *  on must be turned off in a sealed thread too. Keyed by where the path resolves and when that file last changed.
 *  Never through the SDK's launcher script, which a compiled Briefy has no disk copy of. */
const asStands = (bin: string): string => {
  const real = attempt(() => realpathSync(bin));
  const file = real.ok ? real.value : bin;
  const stat = attempt(() => statSync(file));
  return `${file}@${stat.ok ? String(stat.value.mtimeMs) : ''}`;
};
/** `ask`, once per binary as it stands; a null answer is asked again on the next call. */
const perBinary = <T>(ask: (bin: string) => Promise<T | null>): ((bin: string) => Promise<T | null>) => {
  const asked = new Map<string, Promise<T | null>>();
  return (bin) => {
    const key = asStands(bin);
    const once = asked.get(key) ?? ask(bin);
    asked.set(key, once);
    return once.then((v) => {
      if (v === null) asked.delete(key);
      return v;
    });
  };
};
const listFeatures = perBinary<Off>(
  (bin) =>
    new Promise((resolve) => {
      execFile(bin, ['features', 'list'], { timeout: LIST_MS }, (e, out) => {
        resolve(e === null ? featuresOff(out) : null);
      });
    }),
);

/** **The catalog fields that hand a model tools in code** (S147): no feature switch takes them away — every
 *  `code_mode*` off, every feature off, `features.code_mode={enabled=false}` all left them (measured 2026-10-16, CLI
 *  0.160.0, its request caught on a stand-in server). A process that workers share keeps, for them, the tools its
 *  catalog names outright (`native-policy.ts`). */
const CODE_MODE = ['tool_mode', 'multi_agent_version'] as const satisfies readonly CatalogTool[];
export type CodeMode = (typeof CODE_MODE)[number];

/** The CLI's own catalog (`debug models`) with the code mode nobody `requested` taken back (`codex-alone.ts`). */
export const codeModeOff = (catalog: unknown, requested: ReadonlySet<CodeMode> = new Set()): ModelCatalog | null =>
  catalogWithout(catalog, CODE_MODE.filter((f) => !requested.has(f)));

/** The sealed catalog's file, written once per binary as it stands and gone with the daemon: the process is the
 *  sealed thread's alone, so it hands out no tool at all. */
const sealedCatalog = perBinary<string>(async (bin) => {
  const said = await tryCatch(() => liveCodex(bin));
  const catalog = said.ok ? catalogAlone(recordOf(said.value)) : null;
  if (catalog === null) return null;
  const dir = await mkdtemp(join(tmpdir(), 'briefy-sealed-'));
  process.once('exit', () => { rmSync(dir, { recursive: true, force: true }); });
  const file = join(dir, 'models.json');
  await writeFile(file, JSON.stringify(catalog));
  return file;
});

/** The feature a front that holds Briefy's tools reaches them through: off, the thread said "the tool host is disabled". */
const TOOL_HOST = 'code_mode_host';

/** **What a front that holds Briefy's tools turns off** (task row 63): the sealed thread's allowlist — every feature its
 *  CLI lists on but the wire's two — save the tool host. A newer CLI ships features on by default (0.160.0 on 2026-10-04:
 *  `in_app_browser`, `in_app_local_automation`, `sleep_tool`, …) that a list typed for 0.149.1 never named. Null where
 *  the CLI lists none; the caller keeps its dated list then. */
export const frontFeaturesOff = async (bin: string): Promise<Off | null> => {
  const off = await listFeatures(bin);
  return off === null ? null : Object.fromEntries(Object.entries(off).filter(([name]) => name !== TOOL_HOST));
};

/** **No skill nobody asked for** (S147): every feature off, `features.skill_search` too, still listed each skill — the
 *  CLI's five bundled, yours and the repo's — in the thread's instructions. Unlisted, none is; a skill the turn names
 *  itself (`$name`, or a `skill` input item) is still read in whole, which a skill turned off in `skills.config` is
 *  not (measured 2026-10-16, CLI 0.160.0, its request caught on a stand-in server). */
const SKILLS_UNLISTED = { include_instructions: false } as const;

type Config = Readonly<Record<string, unknown>>;
/** `config`: the thread's own. `server`: its process's — `model_catalog_json` is read where the app-server starts, and
 *  a thread's config naming it changed nothing (measured 2026-10-16, CLI 0.160.0). */
export type Sealed = { readonly config: Config; readonly server: Config };

/** The `--config` of a sealed thread on the codex at `bin`, and of the process it runs on, or why none can be opened. */
export const sealedConfig = async (bin: string): Promise<Result<Sealed, string>> => {
  const features = await listFeatures(bin);
  if (features === null) return err('its CLI did not list its features');
  const catalog = await sealedCatalog(bin);
  if (catalog === null) return err('its CLI did not list its models');
  const servers = serversOff(ownConfig());
  if (servers === null) return err('an MCP server in your codex config cannot be turned off by name');
  return ok({ config: { features, skills: SKILLS_UNLISTED, ...LISTS_NOTHING, ...(Object.keys(servers).length === 0 ? {} : { mcp_servers: servers }) }, server: { model_catalog_json: catalog } });
};

/** **The features a thread starts with on a process that workers share** (the native owner, `native-policy.ts`): every
 *  one the process's config names, off — the owner names each its CLI lists on, and turns on only its workers' shell
 *  and image viewer. A thread's `features` takes the place of its process's whole table: a thread naming 19 had
 *  `sleep_tool` back (`clock.sleep`), which its process had off (pinned 0.163.0, 2026-11-16, its request caught on a
 *  stand-in server). So a thread never names a part of it. */
const ownerFeaturesOff = async (server: AppServer | undefined): Promise<Result<Off, string>> => {
  const read = server === undefined ? err('no native Codex process is open') : await server.call('config/read', { includeLayers: false });
  if (!read.ok) return err(`its Codex did not say which features it has: ${read.error}`);
  const named = isObject(read.value['config']) ? read.value['config']['features'] : null;
  return isObject(named) ? ok(Object.fromEntries(Object.keys(named).map((name) => [name, false]))) : err('its Codex did not say which features it has');
};

/** **A thread on the native owner**, whose catalog a thread cannot change, on that process as it is (`server` names
 *  nothing). Sealed, it lists nothing more. A front holds Briefy's tools as the thread's own (`codex-dynamic.ts`) and
 *  needs none of the CLI's, nor its question, which nobody answers on this path (`codexDynamicAnswer` takes tool calls
 *  alone). The clock the catalog names stays either way: 0.163.0 has three `tools` switches, `web_search`,
 *  `experimental_request_user_input` and `update_plan`, none for it. (0.160.0 also kept the catalog's async question
 *  with the question switched off; the pinned runtime does not.) */
export const onOwner = async (server: AppServer | undefined, o: { readonly sealed: boolean }): Promise<Result<Sealed, string>> => {
  const features = await ownerFeaturesOff(server);
  return features.ok ? ok({ config: { features: features.value, ...(o.sealed ? LISTS_NOTHING : { web_search: 'disabled', ...NO_QUESTION }) }, server: {} }) : features;
};
