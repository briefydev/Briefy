// Which Codex a session with no sandbox runs on: one that runs Briefy's hook and says in it where a command runs.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unheld } from './codex-holds.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';

/** A Codex that lists each hook its config names, with this said of it. `fails`: it ends without an answer that many times first. */
const listing = async (said: string, fails = 0): Promise<string> => {
  const file = join(await tempDir(), 'codex');
  writeFileSync(file, `#!/bin/sh
echo x >> "$0.asked"; [ "$(wc -l < "$0.asked")" -gt ${String(fails)} ] || exit 1
hooks=$(sed -n 's/^\\("[^"]*"\\) = .*/{"key":\\1,"currentHash":"sha256:c",${said}},/p' "$CODEX_HOME/config.toml" | tr -d '\\n')
while read -r line; do case "$line" in
*'"initialize"'*) echo '{"id":1,"result":{}}';;
*'"hooks/list"'*) echo "{\\"id\\":2,\\"result\\":{\\"data\\":[{\\"hooks\\":[\${hooks%,}]}]}}";;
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
