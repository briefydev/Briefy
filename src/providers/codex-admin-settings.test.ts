// What the pinned Codex answers on a computer an administrator set up, and what Briefy reads in it. The settings are
// written by a CI step of this file's own (`ci.yml`), never here: a developer's machine is not changed.
import { expect } from 'vitest';
import { codexDynamicSettings } from './codex-dynamic.js';
import { commandsUnasked, imposedOn, nativeUnder } from './codex-imposed.js';
import { chatPolicy } from './codex-policy.js';
import { stopNativeOwner } from './native-owner.js';
import { pinnedOwner } from './pinned-codex-fixture.js';
import type { OwnDoor } from './types.js';
import { ok } from '../core/result.js';
import { tempRepo } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

const FILE = '/etc/codex/managed_config.toml';
const LIVE_MS = 90_000;
/** A provider nothing answers: a thread opens on it with no sign-in, and no model can be reached. */
const NOWHERE = { model_provider: 'stand', model_providers: { stand: { name: 'stand', base_url: 'http://127.0.0.1:9/v1', wire_api: 'responses', requires_openai_auth: false } } };
/** A chat's door on a turn nobody typed. */
const DOOR: OwnDoor = { permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined, typed: () => false };

onHost('Briefy names the administrator’s file for each setting the pinned Codex reports from it', { timeout: LIVE_MS }, async (ctx) => {
  const server = await pinnedOwner(ctx, { config: NOWHERE, facts: { 'the Codex settings that CI writes for this file': process.env['BRIEFY_CODEX_SETTINGS'] === FILE } });
  try {
    const cwd = await tempRepo();
    expect(await server.call('config/read', { cwd, includeLayers: true })).toMatchObject({ ok: true, value: { config: { approval_policy: 'never' } } });
    expect(await server.call('configRequirements/read', {})).toMatchObject({ ok: true, value: { requirements: { allowedApprovalPolicies: ['never'] } } });
    expect(await server.call('hooks/list', { cwds: [cwd] })).toMatchObject({ ok: true, value: { data: [{ hooks: [{ eventName: 'permissionRequest', sourcePath: FILE, enabled: true }] }] } });

    const read = await imposedOn(server, cwd);
    if (!read.ok) throw new Error(read.error);
    expect(read.value.above).toMatchObject([{ name: { type: 'legacyManagedConfigTomlFromFile', file: FILE }, config: { approval_policy: 'never' } }]);
    const asks = `${FILE} sets when Codex asks, and it does not ask about every call`;
    expect(await commandsUnasked(read.value)).toBe(asks);
    expect(await nativeUnder(server, cwd, read.value)).toEqual({ config: {}, said: [`a Codex hook of this computer can answer before Briefy is asked: ${FILE}`] });

    const asked = { ...codexDynamicSettings({ cwd, prefix: '', tools: [], effort: 'none', config: {} }), approvalPolicy: 'untrusted', approvalsReviewer: 'user' };
    const thread = await server.call('thread/start', { ...asked, model: 'gpt-6.1-sol' });
    if (!thread.ok) throw new Error(thread.error);
    expect(thread.value).toMatchObject({ approvalPolicy: 'never', approvalsReviewer: 'user' });
    const chat = chatPolicy(DOOR, { cwd, inside: () => false });
    expect(await chat.changed(server, thread.value)).toBe(true);
    expect(chat.told(await chat.way())).toEqual([expect.stringContaining(asks)]);
    await chat.close();
  } finally {
    expect(await stopNativeOwner(server)).toEqual(ok(undefined));
  }
});
