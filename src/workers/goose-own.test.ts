import { describe, expect, it } from 'vitest';
import { withoutPlugin } from './goose-own.js';

const PLUGIN = '/work/shop/.agents/plugins/briefy-1';
const OURS = `  ${PLUGIN}:\n    enabled: true\n`;
const THEIRS = '  /home/me/.agents/plugins/lint:\n    enabled: false\n';
const LATE = '  /home/me/.agents/plugins/notes:\n    enabled: true\n';
const without = (config: string, before = ''): string | null => withoutPlugin(config, { before, plugin: PLUGIN });

describe('the user’s Goose config after a tab', () => {
  it('keeps their choices, and a plugin and a setting that came in the tab, and nothing of Briefy’s', () => {
    expect(without(`GOOSE_MODE: approve\nplugins:\n${THEIRS}${OURS}${LATE}extensions: {}\n`)).toBe(`GOOSE_MODE: approve\nplugins:\n${THEIRS}${LATE}extensions: {}\n`);
    expect(without(`plugins:\n${THEIRS}${OURS}`)).toBe(`plugins:\n${THEIRS}`);
  });

  it('has no record of plugins where the user has none', () => {
    expect(without(`GOOSE_MODE: approve\nplugins:\n${OURS}`)).toBe('GOOSE_MODE: approve\n');
  });

  it('is the text from before the tab, comments too, where the tab changed nothing in it', () => {
    const before = `# mine\nGOOSE_MODE: auto\nplugins: # chosen\n${THEIRS}`;
    expect(without(`GOOSE_MODE: auto\nplugins:\n${THEIRS}${OURS}`, before)).toBe(before);
  });

  it('takes out an entry whose path is long', () => {
    const plugin = `/work/${'shop'.repeat(40)}/briefy-1`;
    expect(withoutPlugin(`plugins:\n  ? ${plugin}\n  : enabled: true\n${THEIRS}`, { before: '', plugin })).toBe(`plugins:\n${THEIRS}`);
  });

  it('is left alone where it has nothing of Briefy’s, and where the entry cannot be taken out alone', () => {
    expect(without(`plugins:\n${THEIRS}`)).toBe(`plugins:\n${THEIRS}`);
    expect(without(`{"plugins":{"${PLUGIN}":{"enabled":true}},"GOOSE_MODE":"auto"}`)).toBeNull();
  });
});
