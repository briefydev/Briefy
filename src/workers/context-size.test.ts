// A size the user set says so only where nothing of their own wins over it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { holdSettings } from '../core/setting.js';
import { contextNow } from './context-size.js';
import { tempDir } from './fixture.js';

afterEach(() => { holdSettings({}); });

const NAME = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
/** The size as the dialog reads it, for a user with these settings and this environment. */
const read = async (own: object, env: NodeJS.ProcessEnv = {}): ReturnType<typeof contextNow> => {
  const from = await tempDir();
  mkdirSync(join(from, '.claude'));
  writeFileSync(join(from, '.claude', 'settings.json'), JSON.stringify(own));
  return contextNow(env, from);
};

it.each([
  { set: 'nothing of theirs', own: { autoCompactWindow: 300_000 }, wins: '' },
  { set: 'an effort for a model', own: { modelSettings: { opus: { effortLevel: 'high' } } }, wins: '' },
  { set: 'a size for a model', own: { modelSettings: { opus: { autoCompactWindow: 400_000 } } }, wins: 'your Claude Code settings set a size per model, which can win' },
  { set: 'the variable in the environment', own: {}, env: { [NAME]: '150000' }, wins: `${NAME} in your environment wins over it` },
  { set: 'the variable in their settings', own: { env: { [NAME]: '150000' } }, wins: `${NAME} in your environment wins over it` },
  { set: 'compaction off', own: { autoCompactEnabled: false }, wins: 'your Claude Code settings turn automatic compaction off' },
])('says what wins over the size set: $set', async ({ own, env, wins }) => {
  holdSettings({ '': { contextSize: 200_000 } });
  expect(await read(own, env)).toEqual({ tokens: 200_000, wins });
});

it('says nothing of theirs wins where no size is set', async () => {
  expect(await read({ modelSettings: { opus: { autoCompactWindow: 400_000 } } }, { [NAME]: '150000' })).toEqual({ tokens: null, wins: '' });
});
