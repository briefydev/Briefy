// `briefy lid` (`lid.ts`): the lines the one admin prompt runs, and the words it answers. Nothing here asks for the
// password or touches the machine's sleep.
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LID_PLIST, LID_SCRIPT, lidPlist, lidScript } from './harness/lid.js';
import { adminScript, installLine, lidVerb, placeLine, removeLine } from './lid.js';
import { tempDir } from './workers/fixture.js';
import { insideJail } from './workers/jail-fixture.js';

describe('briefy lid', () => {
  it('installs both files root-owned and loads the job in one line, and removes them with normal sleep put back', () => {
    const [script, plist] = [lidScript("/Users/x y/it's"), lidPlist()], line = installLine(script, plist);
    expect([...line.matchAll(/\/bin\/echo (\S+) \|/gu)].map((m) => Buffer.from(m[1] ?? '', 'base64').toString())).toEqual([script, plist]);
    expect([...line.matchAll(/\/bin\/(?:chmod|mv -f) .*?(?= &&| \|\|)/gu)].map((m) => m[0])).toEqual(['755', LID_SCRIPT, '644', LID_PLIST].map((to, i) => (i % 2 === 0 ? `/bin/chmod ${to} "$made"` : `/bin/mv -f "$made" '${to}'`)));
    expect(line.match(/chown root:wheel "\$made"/gu)).toHaveLength(2);
    expect(line).toContain(`/bin/launchctl bootstrap system ${LID_PLIST}`);
    expect(removeLine()).toMatch(/rm -f .*; \/usr\/bin\/pmset -a disablesleep 0$/u);
  });

  it.runIf(process.platform === 'darwin' && !insideJail())('installs the text it was given, whole and with its mode, in place of what lay at the name, and nothing where a step fails', async () => {
    const dir = await tempDir(), to = join(dir, "it's installed"), other = join(dir, 'other');
    writeFileSync(other, 'as it was');
    symlinkSync(other, to);
    const script = lidScript("/Users/x y/$(it)'s `\"home\"`");
    const { uid, gid } = userInfo(), o = { to, mode: '755', beside: to, owner: `${String(uid)}:${String(gid)}` };
    execFileSync('/bin/sh', ['-c', placeLine(script, o)]);
    expect(() => execFileSync('/bin/sh', ['-c', `${placeLine('other', { ...o, mode: 'none' })} && echo on`], { stdio: 'ignore' })).toThrow();
    expect([readFileSync(to, 'utf8'), lstatSync(to).isSymbolicLink(), (lstatSync(to).mode & 0o777).toString(8)]).toEqual([script, false, '755']);
    expect([readFileSync(other, 'utf8'), readdirSync(dir).sort()]).toEqual(['as it was', ["it's installed", 'other']]);
  });

  it('asks for the admin password once, with the line escaped for AppleScript', () => {
    expect(adminScript('echo "a\\b"')).toBe('do shell script "echo \\"a\\\\b\\"" with administrator privileges');
  });

  it('answers a wrong line with its usage, and asks for nothing', async () => {
    const said = await lidVerb(['on', '--always']);
    expect(said.ok ? said.value : said.error).toMatch(process.platform === 'darwin' ? /^usage: briefy lid on \[--battery\] \| off \| status$/u : /macOS only/u);
  });
});
