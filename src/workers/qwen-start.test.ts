// A session with no sandbox on the real Qwen, up to the first event its hook tells Briefy.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'vitest';
import { PTY } from '../core/budgets.js';
import { onPath } from '../providers/cli-bins.js';
import { heardFirst } from './first-hook.js';
import { homeIn, tempDir, tempRepo } from './fixture.js';
import { roomOnlyAdapters } from './index.js';
import { needs, onHost } from './jail-fixture.js';
import { firstHook, newSession, opensIn, runsUntilClosed, written } from './own-fixture.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `qwen-<version>`. */
const QWENS = ['0.31.1'] as const;
const RUN_MS = 3 * PTY.qwenFirstHookMs;

describe('a Qwen session with no sandbox', () => {
  for (const version of QWENS) onHost(`is heard on the user’s own folder within the time it has (${version})`, { timeout: RUN_MS }, async (ctx) => {
    const file = onPath(`qwen-${version}`), door = roomOnlyAdapters().find((each) => each.capability.id === 'qwen')?.room;
    needs(ctx, { [`Qwen Code ${version} on the PATH as qwen-${version}`]: file !== null });
    if (file === null || door === undefined) throw new Error('Qwen has no sessions');
    const root = realpathSync(await tempDir()), cwd = await tempRepo(join(root, 'checkout'));
    written(join(root, '.qwen'), { 'settings.json': JSON.stringify({ security: { auth: { selectedType: 'openai' } } }) });
    // Nothing answers there.
    const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: root, TERM: 'xterm-256color', OPENAI_API_KEY: 'placeholder', OPENAI_BASE_URL: 'http://127.0.0.1:9', OPENAI_MODEL: 'model' });
    const o = opensIn(door, PTY.qwenFirstHookMs, { cwd, workerId: 'qwen-first', vendorHome: homeIn(root), environment });
    await runsUntilClosed(await firstHook(`Qwen ${version}`, () => heardFirst(o, newSession(file))));
  });
});
