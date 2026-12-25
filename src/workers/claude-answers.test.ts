// Who answered a permission prompt, as the CLI's own telemetry says it to the session's listener.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claudeAnswers } from './claude-answers.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import type { CallAnswers } from './session-calls.js';

let home = '';
beforeEach(async () => { home = await tempDir(); vi.stubEnv('CLAUDE_CONFIG_DIR', home); });
afterEach(() => { vi.unstubAllEnvs(); });

const heard = async (test: (answers: CallAnswers) => Promise<void>): Promise<void> => {
  const answers = await claudeAnswers({ PATH: '/usr/bin' });
  if ('unheard' in answers) throw new Error(answers.unheard);
  try { await test(answers); } finally { answers.close(); }
};
/** An event as the CLI sends it, with the header it was started with or another. */
const sends = async ({ env }: CallAnswers, said: Readonly<Record<string, string>>, header = env['OTEL_EXPORTER_OTLP_HEADERS'] ?? ''): Promise<number> => {
  const attributes = Object.entries({ 'event.name': 'tool_decision', decision: 'accept', ...said }).map(([key, stringValue]) => ({ key, value: { stringValue } })), [name = '', secret = ''] = header.split('=');
  const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [...attributes, { key: 'event.sequence', value: { intValue: 1 } }] }] }] }] });
  return (await fetch(`${env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? ''}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json', [name]: secret }, body })).status;
};

describe('who answered a permission prompt', () => {
  onHost('is the user where the CLI says so of that call, and nobody where it names another source or a refusal', () => heard(async (answers) => {
    const said = { user_temporary: true, user_permanent: true, hook: false, config: false, classifier: false, unknown: false, 'a later one': false };
    for (const source of Object.keys(said)) expect(await sends(answers, { tool_use_id: source, source })).toBe(200);
    await sends(answers, { tool_use_id: 'refused', source: 'user_temporary', decision: 'reject' });
    expect(await Promise.all([...Object.keys(said), 'refused'].map(answers.byUser))).toEqual([...Object.values(said), false]);
  }));

  onHost('is waited for a moment, and is nobody where nothing came', () => heard(async (answers) => {
    const waits = answers.byUser('c-1');
    await sends(answers, { tool_use_id: 'c-1', source: 'user_temporary' });
    expect([await waits, await answers.byUser('c-2')]).toEqual([true, false]);
  }));

  onHost('is what the CLI said first of a call', () => heard(async (answers) => {
    for (const source of ['hook', 'user_temporary']) await sends(answers, { tool_use_id: 'c-1', source });
    expect(await answers.byUser('c-1')).toBe(false);
  }));

  onHost('is not taken from a sender without the session’s own secret, nor from another session', () => heard(async (one) => { await heard(async (other) => {
    expect(await sends(one, { tool_use_id: 'c-1', source: 'user_temporary' }, 'x-briefy-session=another')).toBe(404);
    expect(await sends(one, { tool_use_id: 'c-1', source: 'user_temporary' }, other.env['OTEL_EXPORTER_OTLP_HEADERS'])).toBe(404);
    expect(await one.byUser('c-1')).toBe(false);
  }); }));
});

describe('what the CLI is started with to say it', () => {
  onHost('sends its events to this machine alone, and asks for none of their content', () => heard(({ env }) => {
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_CODE_ENABLE_TELEMETRY', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_LOGS_EXPORTER', 'OTEL_LOGS_EXPORT_INTERVAL']);
    expect(new URL(env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? '').hostname).toBe('127.0.0.1');
    return Promise.resolve();
  }));

  const THEIRS = JSON.stringify({ env: { OTEL_METRICS_EXPORTER: 'prometheus' } }), HELPER = JSON.stringify({ otelHeadersHelper: '/bin/headers' });
  it.each([['their environment', { CLAUDE_CODE_ENABLE_TELEMETRY: '0' }, 'settings.json', '{}'], ['their settings', {}, 'settings.json', THEIRS], ['a helper of theirs', {}, 'settings.json', HELPER],
    ['the settings their organization serves', {}, 'remote-settings.json', THEIRS], ['a file that is no JSON', {}, 'remote-settings.json', '{'], ['settings that are no object', {}, 'settings.json', '[]'],
  ])('is nothing where telemetry is set up in %s', async (_where, variables, file, text) => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, file), text);
    expect(await claudeAnswers({ PATH: '/usr/bin', ...variables })).toEqual({ unheard: 'this CLI’s telemetry is already set up and is left as it is, so each push from this session is asked about on a card at this machine' });
  });

  it('is nothing where a settings file is there and cannot be read', async () => {
    await mkdir(join(home, 'settings.json'), { recursive: true });
    expect(await claudeAnswers({ PATH: '/usr/bin' })).toHaveProperty('unheard');
  });
});
