// `briefy lid` (`lid.ts`): the lines the one admin prompt runs, and the words it answers. Nothing here asks for the
// password or touches the machine's sleep.
import { describe, expect, it } from 'vitest';
import { LID_PLIST, LID_SCRIPT } from './harness/lid.js';
import { adminScript, installLine, lidVerb, removeLine } from './lid.js';

describe('briefy lid', () => {
  it('installs both files root-owned and loads the job in one line, and removes them with normal sleep put back', () => {
    const line = installLine("/tmp/x y/it's.sh", '/tmp/p.plist');
    expect(line).toContain(`/usr/bin/install -o root -g wheel -m 755 '/tmp/x y/it'\\''s.sh' ${LID_SCRIPT}`);
    expect(line).toContain(`/bin/launchctl bootstrap system ${LID_PLIST}`);
    expect(removeLine()).toMatch(/rm -f .*; \/usr\/bin\/pmset -a disablesleep 0$/u);
  });

  it('asks for the admin password once, with the line escaped for AppleScript', () => {
    expect(adminScript('echo "a\\b"')).toBe('do shell script "echo \\"a\\\\b\\"" with administrator privileges');
  });

  it('answers a wrong line with its usage, and asks for nothing', async () => {
    const said = await lidVerb(['on', '--always']);
    expect(said.ok ? said.value : said.error).toMatch(process.platform === 'darwin' ? /^usage: briefy lid on \[--battery\] \| off \| status$/u : /macOS only/u);
  });
});
