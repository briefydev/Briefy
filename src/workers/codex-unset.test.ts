import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { unsetHere } from './codex-unset.js';
import { tempDir } from './fixture.js';

const NOTE = 'tool servers in your Codex config read variables this worker does not have: ';
const WAY = '. A new task of yours that runs with no sandbox has what the terminal you type it in sets';
const SETTING = ' (/settings own-work)';
const ENV = { PATH: '/usr/bin', LANG: 'here-value' };

const saidOf = async (config: string | null, env: Readonly<Record<string, string>> = ENV): Promise<readonly string[]> => {
  const home = await tempDir();
  if (config !== null) writeFileSync(join(home, 'config.toml'), config);
  return unsetHere(home, env);
};
const HTTP = '[mcp_servers.docs]\nurl = "https://docs.example/mcp"\n', STDIO = '[mcp_servers.docs]\ncommand = "serve"\n';

it.each([
  ['bearer_token_env_var', `${HTTP}bearer_token_env_var = "DOCS_TOKEN"`],
  ['env_http_headers', `${HTTP}env_http_headers = { "X-Key" = "DOCS_TOKEN" }`],
  ['env_vars', `${STDIO}env_vars = ["DOCS_TOKEN"]`],
  ['env_vars with its source', `${STDIO}env_vars = [{ name = "DOCS_TOKEN", source = "local" }]`],
])('names the server and the variable of %s that the worker lacks, and nothing once it is there', async (_field, config) => {
  expect(await saidOf(config)).toEqual([`${NOTE}“docs” DOCS_TOKEN${WAY}${SETTING}`]);
  expect(await saidOf(config, { ...ENV, DOCS_TOKEN: 'there' })).toEqual([]);
});

it.each([
  ['no config', null],
  ['a config that names no server', 'model = "gpt-6.1-sol"'],
  ['a server that reads no variable', `${STDIO}args = ["--stdio"]`],
  ['a server that is switched off', `${STDIO}enabled = false\nenv_vars = ["DOCS_TOKEN"]`],
  ['a server whose entry sets the variable itself', `${STDIO}env_vars = ["DOCS_TOKEN"]\nenv = { DOCS_TOKEN = "written" }`],
  ['a variable of another machine', `${STDIO}env_vars = [{ name = "DOCS_TOKEN", source = "remote" }]`],
])('says nothing for %s', async (_case, config) => {
  expect(await saidOf(config)).toEqual([]);
});

it('names every server in one note, and no value the config or the environment holds', async () => {
  const token = `ghp_${'a1B2'.repeat(9)}`;
  const said = await saidOf(`${STDIO}env_vars = ["LANG", "DOCS_ORG", "DOCS_TOKEN"]\nenv = { MODE = "written-value" }\n[mcp_servers.tickets]\nurl = "https://tickets.example/mcp?key=address-value"\nbearer_token_env_var = "${token}"\nhttp_headers = { "X-Team" = "header-value" }`);
  expect(said).toEqual([`${NOTE}“docs” DOCS_ORG, DOCS_TOKEN; “tickets” [secret hidden]${WAY}${SETTING}`]);
});

it('does not say a worker with no sandbox has a variable its Codex is never given', async () => {
  const reads = (names: string): string => `${STDIO}env_vars = [${names}]`;
  expect(await saidOf(reads('"OPENAI_API_KEY"'))).toEqual([`${NOTE}“docs” OPENAI_API_KEY`]);
  expect(await saidOf(reads('"OPENAI_API_KEY", "DOCS_TOKEN"'))).toEqual([`${NOTE}“docs” OPENAI_API_KEY, DOCS_TOKEN${WAY}, but for OPENAI_API_KEY${SETTING}`]);
});
