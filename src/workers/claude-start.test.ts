// A session with no sandbox on the real CLI, in a trusted checkout whose project names a tool server nobody has approved yet.
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { PTY } from '../core/budgets.js';
import { claudeExecutable, cliVersion } from '../providers/cli-bins.js';
import { claudeCodeAdapter } from './claude-code.js';
import { heardElsewhere, heardFirst, Unheard } from './first-hook.js';
import { tempDir } from './fixture.js';
import { needs, onHost } from './jail-fixture.js';
import { firstHook, newSession, opensIn, OWN, runsUntilClosed } from './own-fixture.js';
import { TerminalEnvironment } from './terminal-env.js';

const RUN_MS = 3 * PTY.trustedFirstHookMs;
/** The wait in the checkout, where a CLI that asks about the tool server first tells no event at all. The start in an empty
 *  folder that follows has the product's whole wait. */
const CHECKOUT_MS = 10_000;

describe('a session on the real CLI', () => {
  onHost('is heard in a trusted checkout with a tool server to approve, or in an empty folder', { timeout: RUN_MS }, async (ctx) => {
    const { pathToClaudeCodeExecutable: file } = claudeExecutable(), door = claudeCodeAdapter.room, root = realpathSync(await tempDir()), [cwd, home] = [join(root, 'checkout'), join(root, 'home')];
    needs(ctx, { 'the CLI beside the installed SDK': file !== undefined });
    if (file === undefined || door === undefined) throw new Error('this CLI has no sessions');
    for (const dir of [cwd, home]) mkdirSync(dir);
    writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { theirs: { command: 'true' } } }));
    // Nothing answers there, and no login is read.
    const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: root, TERM: 'xterm-256color', ANTHROPIC_AUTH_TOKEN: 'placeholder', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' });
    const o = opensIn(door, PTY.trustedFirstHookMs, { cwd, workerId: 'first', vendorHome: home, environment });
    const room = newSession(file, { ...OWN, trusts: cwd });
    const version = await cliVersion(file), called = `Claude Code ${version.ok ? version.value : 'of an unknown version'}`;
    const came = await firstHook(called, () => heardFirst({ ...o, waitMs: CHECKOUT_MS }, room)).catch((e: unknown) => { if (e instanceof Unheard) return e; throw e; });
    if (came instanceof Unheard) expect(came.where).toBe('checkout');
    const worker = came instanceof Unheard ? await firstHook(`${called}, in an empty folder first`, () => heardElsewhere(o, { ...room, session: randomUUID() })) : came;
    await runsUntilClosed(worker);
  });
});
