// Which Codex a session with no sandbox runs on: one that runs Briefy's hook and says in it where a command runs.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { codexAdapterFor } from './codex.js';
import { unheld } from './codex-holds.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { OWN } from './own-fixture.js';
import { NeedsSandbox } from './own-start.js';
import { TerminalEnvironment } from './terminal-env.js';

/** A Codex that lists each hook its command line trusts, with this said of it. `fails`: it ends without an answer that many times first. */
const listing = async (said: string, fails = 0): Promise<string> => {
  const file = join(await tempDir(), 'codex');
  writeFileSync(file, `#!/bin/sh
echo "$DEPLOY_TOKEN" >> "$0.asked"; [ "$(wc -l < "$0.asked")" -gt ${String(fails)} ] || exit 1
hooks=$(printf '%s' "$*" | grep -o '"[^"]*hooks\\.json:[^"]*"' | sed 's/.*/{"key":&,"currentHash":"sha256:c",${said}},/' | tr -d '\\n')
while read -r line; do case "$line" in
*'"initialize"'*) echo '{"id":1,"result":{}}';;
*'"hooks/list"'*) printf '%s\\n' "$line" >> "$0.lines"; echo "{\\"id\\":2,\\"result\\":{\\"data\\":[{\\"hooks\\":[\${hooks%,}]}]}}";;
esac; done
`, { mode: 0o755 });
  return file;
};

describe('a session of the user’s own', () => {
  it('has the sandbox on a Codex whose hook does not say where a command runs, which is named', async () => {
    expect(await unheld({ file: '/no/such/codex', version: '0.165.0' })).toMatch(/^Codex 0\.165\.0 does not say which folder.*0\.166\.0 and later/u);
  });

  onHost('has none where Codex lists each hook of Briefy’s as trusted and on, and the sandbox where it does not', async () => {
    const found: (string | null)[] = [];
    for (const said of ['"enabled":true,"trustStatus":"trusted"', '"enabled":true,"trustStatus":"untrusted"', '"enabled":false,"trustStatus":"trusted"']) found.push(await unheld({ file: await listing(said), version: '0.166.0' }));
    expect(found.map((why) => why?.slice(0, 'Codex 0.166.0 does not list Briefy’s hook'.length) ?? null)).toEqual([null, 'Codex 0.166.0 does not list Briefy’s hook', 'Codex 0.166.0 does not list Briefy’s hook']);
  });

  onHost('is asked about once more where Codex does not answer, and the row says so where it does not again', async () => {
    const trusted = '"enabled":true,"trustStatus":"trusted"';
    expect(await unheld({ file: await listing(trusted, 1), version: '0.166.0' })).toBeNull();
    expect(await unheld({ file: await listing(trusted, 2), version: '0.166.0' })).toMatch(/^Codex 0\.166\.0 did not answer which hooks it runs/u);
  });
});

describe('each start of such a session', () => {
  const start = async (file: string, own: typeof OWN | null = OWN, environment?: TerminalEnvironment) => {
    const home = await tempDir(), cwd = await tempDir(), user = await tempDir();
    vi.stubEnv('CODEX_HOME', user);
    return { cwd, home, user, ready: (): Promise<unknown> => Promise.resolve(codexAdapterFor(null).room?.prepare?.({ home, cwd, file, jail: unjailed(), reads: () => true, own: own ?? undefined, environment })) };
  };
  afterEach(() => { vi.unstubAllEnvs(); });

  onHost('asks Codex for the hooks it runs in the session’s own checkout, and goes on where Briefy’s are among them', async () => {
    const file = await listing('"enabled":true,"trustStatus":"trusted"'), { cwd, ready } = await start(file);
    expect(await ready()).toEqual([]);
    expect(readFileSync(`${file}.lines`, 'utf8').trim().split('\n').map((line) => line.includes(JSON.stringify([cwd])))).toEqual([true]);
  });

  onHost('asks in the variables of the terminal the session was opened from', async () => {
    const file = await listing('"enabled":true,"trustStatus":"trusted"'), { ready } = await start(file, OWN, TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', DEPLOY_TOKEN: 'theirs' }));
    await ready();
    expect(readFileSync(`${file}.asked`, 'utf8')).toBe('theirs\n');
  });

  onHost.each([['are not listed as on', '"enabled":false,"trustStatus":"trusted"', 0, /^Codex does not list Briefy’s hook as one it runs in this tab/u], ['are not answered for', '"enabled":true,"trustStatus":"trusted"', 2, /^Codex did not answer which hooks it runs in this tab/u]] as const)('asks for the sandbox where Briefy’s %s', async (_what, said, fails, why) => {
    const { ready } = await start(await listing(said, fails)), failed = await ready().catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(NeedsSandbox);
    expect(failed).toHaveProperty('message', expect.stringMatching(why));
  });

  it('gives one kept in the sandbox the settings of a sandboxed home', async () => {
    const { home, user, ready } = await start('/no/such/codex', null), theirs = '[model_providers.acme]\nname = "Acme"\nexperimental_bearer_token = "secret"\n';
    for (const at of [user, home]) writeFileSync(join(at, 'config.toml'), theirs);
    await ready();
    expect([readFileSync(join(home, 'config.toml'), 'utf8').trim(), readFileSync(join(user, 'config.toml'), 'utf8')]).toEqual(['[model_providers.acme]\nname = "Acme"', theirs]);
  });

  onHost('asks nothing of a Codex that has the sandbox', async () => {
    const file = await listing('"enabled":true,"trustStatus":"trusted"'), { ready } = await start(file, null);
    await ready();
    expect(existsSync(`${file}.asked`)).toBe(false);
  });
});
