// A fixed native-owner policy. Role-specific restrictions belong to threads, never a second renewing owner.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writeNativeFile } from './native-files.js';
import { codeModeOff, featuresOff } from './codex-sealed.js';
import { recordOf } from '../core/schema.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { CODEX_SHELL_CONFIG } from '../workers/env.js';

const run = promisify(execFile);
const CATALOG_BYTES = 8388608;
export const NATIVE_CATALOG_FILE = 'native-models.json';
/** Older names a config may still turn a feature on by, read after the feature's own: off too, or they would win. Codex
 *  passes over `imagegenext` where `image_generation` is named, as it is here. */
const OLD_NAMES_OFF = { connectors: false, memory_tool: false, request_permissions: false, telepathy: false };
/** Codex's defaults, named so the home's own config cannot take from a command a variable Briefy gives it. */
const ALL_VARIABLES = { inherit: 'all', exclude: [], include_only: [] };
type Policy = { readonly config: Readonly<Record<string, unknown>>; readonly catalog: string };

/** Both inspection commands use an EMPTY home; --bundled explicitly disables model refresh. */
export const nativePolicy = async (bin: string, profile: string): Promise<Result<Policy, string>> => {
  const made = await tryCatch(async () => {
    const inspect = await mkdtemp(join(profile, 'briefy-inspect-'));
    try {
    const opts = { cwd: inspect, env: { HOME: inspect, CODEX_HOME: inspect, PATH: '/usr/bin:/bin' }, timeout: 15000, maxBuffer: CATALOG_BYTES };
    const [listed, models] = await Promise.all([run(bin, ['features', 'list'], opts), run(bin, ['debug', 'models', '--bundled'], opts)]);
    const catalog = codeModeOff(recordOf(models.stdout));
    if (catalog === null) throw new Error('The pinned native Codex catalog could not be read; restore Codex 0.163.0 and retry.');
    const path = join(profile, NATIVE_CATALOG_FILE);
    const catalogText = JSON.stringify(catalog);
    await writeNativeFile(path, catalogText);
    // A worker's own tools stay on: its shell, and `view_image`, which reads through the jailed executor as the shell
    // does — off, a worker could not look at the frames it drew and fetched a vision model instead (#2300, 2026-10-28).
    return { catalog: catalogText, config: {
      ...CODEX_SHELL_CONFIG, shell_environment_policy: ALL_VARIABLES,
      features: { ...featuresOff(listed.stdout, { named: 'all' }), ...OLD_NAMES_OFF, hooks: false, code_mode_host: false, shell_tool: true, unified_exec: true, view_image: true },
      model_catalog_json: path, cli_auth_credentials_store: 'file', notify: [],
      skills: { include_instructions: false }, project_doc_max_bytes: 0, thread_unload_delay_secs: 0,
    } };
    } finally { await rm(inspect, { recursive: true, force: true }); }
  });
  return made.ok ? made : err(made.error.message);
};
