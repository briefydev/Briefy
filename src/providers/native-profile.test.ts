// The private home of Briefy's own Codex sign-in, by what is in it: kept as it is, or moved aside in the same folder.
import { mkdir, readdir, readFile, symlink, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { movedAside, settleProfile } from './native-profile.js';

/** A stand-in Codex that loads every home but one whose config holds `UNLOADABLE`. */
const codex = async (script = '! grep -q UNLOADABLE "$CODEX_HOME/config.toml" 2>/dev/null'): Promise<string> => {
  const bin = join(await tempDir(), 'codex');
  await writeFile(bin, `#!/bin/sh\n${script}\n`);
  await chmod(bin, 0o700);
  return bin;
};
const homeWith = async (config: string): Promise<{ readonly home: string; readonly file: string }> => {
  const home = await tempDir(), file = join(home, 'config.toml');
  await writeFile(file, config);
  return { home, file };
};

beforeEach(() => { movedAside(); });

describe('the private Codex home before a start', () => {
  it.each([
    'model = "gpt-x"\n', 'a_key_of_a_newer_codex = true\n[a_table_of_a_newer_codex]\nx = 1\n', 'notify = ["say", "done"]\n[features]\nhooks = true\n',
    '[mcp_servers.mine]\ncommand = "tool"\n', '[shell_environment_policy]\ninherit = "core"\n', 'cli_auth_credentials_store = "keyring"\n', '',
  ])('leaves a config whose settings Briefy’s own come before, or that it does not know (%j)', async (config) => {
    const { home, file } = await homeWith(config);
    expect(await settleProfile(home, await codex())).toEqual(ok(undefined));
    expect([await readFile(file, 'utf8'), await readdir(home), movedAside()]).toEqual([config, ['config.toml'], []]);
  });

  it.each([
    { config: 'model_provider = "other"\n', why: 'model_provider' }, { config: 'openai_base_url = "http://127.0.0.1:1"\n', why: 'openai_base_url' },
    { config: 'chatgpt_base_url = "http://127.0.0.1:1"\n', why: 'chatgpt_base_url' }, { config: 'forced_login_method = "api"\n', why: 'forced_login_method' },
    { config: '[shell_environment_policy.set]\nA = "b"\n', why: 'shell_environment_policy.set' }, { config: 'model = [\n', why: 'not valid TOML' },
    { config: '# UNLOADABLE\nmodel = "x"\n', why: 'Codex cannot load it' },
  ])('moves aside, whole and in the same folder, a config no value of Briefy’s can come before: $why', async ({ config, why }) => {
    const { home, file } = await homeWith(config), bin = await codex();
    expect(await settleProfile(home, bin)).toEqual(ok(undefined));
    expect(await readdir(home)).toEqual(['config.toml.set-aside']);
    expect(await readFile(`${file}.set-aside`, 'utf8')).toBe(config);
    expect(movedAside()).toEqual([expect.stringContaining(`${file}.set-aside, unchanged: `)]);
    await writeFile(file, config);
    expect(await settleProfile(home, bin)).toEqual(ok(undefined));
    expect((await readdir(home)).sort()).toEqual(['config.toml.set-aside', 'config.toml.set-aside-2']);
    expect(movedAside()).toEqual([expect.stringContaining(why)]);
    expect(movedAside()).toEqual([]);
  });

  it.each([
    { where: 'Codex loads no home at all', script: 'exit 1' },
    { where: 'only the signed-in home does not load', script: '! test -e "$CODEX_HOME/auth.json"' },
    { where: 'the load did not end by itself', script: 'kill -TERM $$' },
    { where: 'it loads only beside the other files of its home', script: 'test -e "$CODEX_HOME/auth.json" || ! test -s "$CODEX_HOME/config.toml"' },
  ])('leaves a config where $where', async ({ script }) => {
    const { home } = await homeWith('model = "x"\n');
    await writeFile(join(home, 'auth.json'), '{}');
    expect(await settleProfile(home, await codex(script))).toEqual(ok(undefined));
    expect((await readdir(home)).sort()).toEqual(['auth.json', 'config.toml']);
    expect(movedAside()).toEqual([]);
  });

  it('reads the keys alone where no Codex is about to start', async () => {
    const { home, file } = await homeWith('# UNLOADABLE\nmodel = "x"\n');
    expect(await settleProfile(home, null)).toEqual(ok(undefined));
    expect(await readdir(home)).toEqual(['config.toml']);
    await writeFile(file, 'forced_login_method = "api"\n');
    expect(await settleProfile(home, null)).toEqual(ok(undefined));
    expect(await readdir(home)).toEqual(['config.toml.set-aside']);
  });

  it('moves aside a folder that holds command rules, and leaves one that holds none', async () => {
    const home = await tempDir(), rules = join(home, 'rules'), bin = await codex();
    await mkdir(rules);
    expect(await settleProfile(home, bin)).toEqual(ok(undefined));
    expect(await readdir(home)).toEqual(['rules']);
    await writeFile(join(rules, 'default.rules'), 'kept');
    expect(await settleProfile(home, bin)).toEqual(ok(undefined));
    expect(await readdir(home)).toEqual(['rules.set-aside']);
    expect(await readFile(join(home, 'rules.set-aside', 'default.rules'), 'utf8')).toBe('kept');
    expect(movedAside()).toEqual([expect.stringContaining(`${rules}.set-aside`)]);
  });

  it('says so of a config that is a link, and changes nothing', async () => {
    const { file } = await homeWith('model = "x"\n'), home = await tempDir();
    await symlink(file, join(home, 'config.toml'));
    expect((await settleProfile(home, await codex())).ok).toBe(false);
    expect(await readdir(home)).toEqual(['config.toml']);
  });
});
