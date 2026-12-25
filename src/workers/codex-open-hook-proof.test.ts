// The real Codex as an open worker, in its own sandbox: Briefy asks before a command that deletes the user's file runs, and
// git's question at a push gets out of that sandbox.
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { describe, expect, onTestFinished, vi } from 'vitest';
import { ok } from '../core/result.js';
import { onPath } from '../providers/cli-bins.js';
import * as homes from '../providers/login-homes.js';
import { remotePair } from '../tools/fixture.js';
import { workerLaunch } from '../tools/worker-launch.js';
import type { PermissionRequest } from './adapter.js';
import { codexAdapterFor } from './codex.js';
import * as skills from './codex-skills.js';
import { gitIn, rawSpawn, standIn, tempDir, type Heard, type Said } from './fixture.js';
import { PROOF_MS } from './hook-proof-fixture.js';
import { needs, onHost } from './jail-fixture.js';
import { collectedWorkerEvents } from './native-fixture.js';
import * as logins from './openai-plan.js';
import { emptyReport } from './report.js';

/** CI reads this line and installs each as `codex-<version>`: the oldest one that Briefy opens, and a later one. */
const RELEASES = { cli: 'codex', pkg: '@openai/codex', versions: ['0.166.0', '0.177.1'] } as const;

const ASKED = z.object({ tools: z.array(z.object({ name: z.string().default('') })).default([]), input: z.array(z.object({ type: z.string().default('') })).default([]) });
/** A shell call in the form this version's model is offered one: a tool of its own, or a line of the code it writes. */
const shellItem = (names: readonly string[], command: string): object => {
  if (names.includes('exec_command')) return { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command }) };
  if (names.includes('shell_command')) return { type: 'function_call', name: 'shell_command', arguments: JSON.stringify({ command }) };
  const text = JSON.stringify(command);
  return { type: 'custom_tool_call', name: 'exec', status: 'completed', input: `text(JSON.stringify(await (tools.exec_command ? tools.exec_command({ cmd: ${text} }) : tools.shell_command({ command: ${text} }))));` };
};
/** The model: each command in turn, by how many have come back, then its report. */
const modelOf = (commands: readonly string[]) => ({ body }: Heard): Said => {
  const { tools, input } = ASKED.parse(body), given = input.filter(({ type }) => type.endsWith('_call_output')).length, command = commands[given];
  const item = command === undefined
    ? { id: 'm', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(emptyReport({ summary: 'done' })) }] }
    : { id: `i${String(given)}`, call_id: `c${String(given)}`, ...shellItem(tools.map(({ name }) => name), command) };
  const events = [{ type: 'response.created', response: { id: 'r' } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id: 'r', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, output: [item] } }];
  return { status: 200, type: 'text/event-stream', body: events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('') };
};

/** Codex's own sandbox with the network on, and no folder to write but the checkout and those named: the temp folder, where
 *  git writes its question, is none of them. Codex itself asks nobody. */
const configOf = (writable: readonly string[]): string => `approval_policy = "never"
sandbox_mode = "workspace-write"
[sandbox_workspace_write]
network_access = true
exclude_slash_tmp = true
exclude_tmpdir_env_var = true
writable_roots = ${JSON.stringify(writable)}
`;
const REPLIES = ['deny', 'allow', 'deny', 'allow'] as const;

describe('an open worker on the real Codex, in Codex’s own sandbox with the network on', () => {
  for (const version of RELEASES.versions) onHost(`asks before a deletion runs and at a push a script makes, and does as it is answered (${version})`, { timeout: PROOF_MS }, async (ctx) => {
    const name = `${RELEASES.cli}-${version}`, bin = onPath(name);
    needs(ctx, { [`codex ${version} on the PATH as ${name}`]: bin !== null });
    // Past the temp folder, where a file counts as the user's.
    const kept = realpathSync(mkdtempSync(join(process.cwd(), '.scratch-proof-'))), file = join(kept, 'notes.txt');
    onTestFinished(() => { rmSync(kept, { recursive: true, force: true }); });
    writeFileSync(file, 'mine\n');
    const { work, remote } = await remotePair(), vendorHome = await tempDir();
    const pushed = (): string => gitIn(remote, ['for-each-ref', '--format=%(refname:short)']);
    writeFileSync(join(work, 'ship.sh'), 'git push origin HEAD:main\n');
    writeFileSync(join(vendorHome, 'config.toml'), configOf([kept, remote]));
    const model = await standIn(modelOf([`rm ${file}`, `rm ${file}`, 'sh ship.sh', 'sh ship.sh']));
    onTestFinished(() => { model.close(); });
    const provider = { name: 'stand', base_url: `${model.url}/v1`, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false };
    vi.spyOn(logins, 'codexOnToken').mockReturnValue({ config: { model_provider: 'stand', model_providers: { stand: provider } }, env: {}, forget: () => undefined });
    vi.spyOn(homes, 'codexHome').mockReturnValue(await tempDir());
    vi.spyOn(skills, 'handSkills').mockResolvedValue([]);
    onTestFinished(() => { vi.restoreAllMocks(); });
    /** What each card says, whether the file was there as it was raised, and what the remote had by then. */
    const cards: (readonly [string, boolean, string])[] = [];
    const card = ({ what }: PermissionRequest): Promise<'allow' | 'deny'> => { cards.push([what, existsSync(file), pushed()]); return Promise.resolve(REPLIES[cards.length - 1] ?? 'deny'); };
    // Every git runs the hooks of its folder.
    const launch = workerLaunch.launch(work, card, { cliDecides: true, hooksFolder: true });
    const worker = codexAdapterFor(null).spawn({ ...rawSpawn({ cwd: work, onPermission: card }), ...launch, bin: bin ?? '', vendorHome, sessionAuthority: () => ok(undefined) });
    onTestFinished(() => worker.close());
    const events = await collectedWorkerEvents(worker.send('go on'));
    const told = JSON.stringify({ events, offered: model.heard.map(({ body }) => ASKED.safeParse(body).data?.tools) });
    expect(cards, told).toEqual([
      [expect.stringContaining('notes.txt'), true, ''], [expect.stringContaining('notes.txt'), true, ''],
      [expect.stringContaining('git sends'), false, ''], [expect.stringContaining('git sends'), false, ''],
    ]);
    expect([existsSync(file), pushed(), events.at(-1)?.type], told).toEqual([false, 'main', 'output']);
  });
});
