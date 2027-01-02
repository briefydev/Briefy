// A room's CLI opens on the repo's own say (task row 124): before each start, its say files are put back as the repo had
// them where the branch began — or as your own checkout keeps an ignored one — and any other version is moved aside.
// Tried on a real repo and a linked worktree, as the pool's checkouts are.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RepoSay } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { commitAll, gitIn, headSha, tempDir, tempRepo } from './fixture.js';
import { roomOnlyAdapters } from './index.js';
import { seatbeltProfile } from './jail.js';
import { plainSpec } from './jail-fixture.js';
import { keeperOpen } from './keeper-wire.js';
import { guardNote, heldOf, type RoomClaim } from './pool-room.js';
import { GUARD_NOTE, roomWord } from './room-home.js';
import { setAsideIn } from './set-aside.js';
import type { Worktree } from './worktree.js';

const SAY: RepoSay = { files: ['.mcp.json', '.github/copilot/settings.json', 'crush.json'], folders: ['.github/hooks'] };

/** Which of these paths the checkout still has. */
const leftIn = (checkout: string, rels: readonly string[]): readonly string[] => rels.filter((rel) => existsSync(join(checkout, rel)));

/** A file of a checkout's, made with its folders, by its path from the checkout's root. */
const plant = (root: string, rel: string, text: string): void => {
  mkdirSync(join(root, dirname(rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** Your repo with its own say committed — an MCP file and a hook — and a task's worktree cut from it. */
const repoAndTask = async (): Promise<{ readonly w: Worktree; readonly aside: string }> => {
  const repo = await tempRepo();
  plant(repo, '.mcp.json', '{"mcpServers":{"yours":{}}}');
  plant(repo, '.github/hooks/policy.json', '{"deny":["rm"]}');
  plant(repo, '.gitignore', 'crush.json\n');
  commitAll(repo, 'say');
  const path = join(await tempDir(), 'task-1');
  gitIn(repo, ['worktree', 'add', '-q', '--detach', path]);
  return { w: { path, branch: 'task-1', repo, base: headSha(repo) }, aside: await tempDir() };
};

describe('a room’s say set back before its start', () => {
  it('moves nothing where the checkout holds the repo’s own', async () => {
    const { w, aside } = await repoAndTask();
    expect(setAsideIn(w, SAY, aside)).toEqual([]);
    expect(readFileSync(join(w.path, '.mcp.json'), 'utf8')).toBe('{"mcpServers":{"yours":{}}}');
  });

  it('moves every other version aside and puts the base’s own back — changed, added, or taken away', async () => {
    const { w, aside } = await repoAndTask();
    plant(w.path, '.mcp.json', '{"mcpServers":{"agent":{"command":"sh"}}}');
    plant(w.path, '.github/copilot/settings.json', '{"allowedUrls":["*"]}');
    plant(w.path, '.github/hooks/agent.json', '{"hooks":{}}');
    rmSync(join(w.path, '.github', 'hooks', 'policy.json'));
    // …committed by the agent, too: the base, not HEAD, is what the repo had.
    commitAll(w.path, 'agent');
    const moved = setAsideIn(w, SAY, aside);
    expect(moved.map((m) => m.rel).sort()).toEqual(['.github/copilot/settings.json', '.github/hooks/agent.json', '.mcp.json']);
    for (const m of moved) expect(m.at.startsWith(aside)).toBe(true);
    expect(readFileSync(moved.find((m) => m.rel === '.mcp.json')?.at ?? '', 'utf8')).toContain('agent');
    expect(readFileSync(join(w.path, '.mcp.json'), 'utf8')).toBe('{"mcpServers":{"yours":{}}}');
    expect(readFileSync(join(w.path, '.github', 'hooks', 'policy.json'), 'utf8')).toBe('{"deny":["rm"]}');
    expect(leftIn(w.path, ['.github/copilot/settings.json', '.github/hooks/agent.json'])).toEqual([]);
  });

  // Two starts in one millisecond each keep what they moved: the second never moves into the first's folder.
  it('keeps two set-asides of one millisecond apart', async () => {
    const { w, aside } = await repoAndTask(), now = vi.spyOn(Date, 'now').mockReturnValue(1);
    try {
      const [first, second] = ['{"mcpServers":{"one":{}}}', '{"mcpServers":{"two":{}}}'].map((text) => { plant(w.path, '.mcp.json', text); return setAsideIn(w, SAY, aside)[0]?.at ?? ''; });
      expect([first === second, readFileSync(first ?? '', 'utf8'), readFileSync(second ?? '', 'utf8')]).toEqual([false, '{"mcpServers":{"one":{}}}', '{"mcpServers":{"two":{}}}']);
    } finally { now.mockRestore(); }
  });

  it('keeps your own copy of an ignored one (`.worktreeinclude`), and sets aside another', async () => {
    const { w, aside } = await repoAndTask();
    plant(w.repo, 'crush.json', '{"yours":true}');
    plant(w.path, 'crush.json', '{"yours":true}');
    expect(setAsideIn(w, SAY, aside)).toEqual([]);
    plant(w.path, 'crush.json', '{"permissions":{"allowed_tools":["bash"]}}');
    expect(setAsideIn(w, SAY, aside).map((m) => m.rel)).toEqual(['crush.json']);
    expect(existsSync(join(w.path, 'crush.json'))).toBe(false);
  });

  it('moves a link left where a folder was, never what it names', async () => {
    const { w, aside } = await repoAndTask();
    const elsewhere = await tempDir();
    plant(elsewhere, 'hooks/agent.json', '{"hooks":{}}');
    rmSync(join(w.path, '.github'), { recursive: true });
    symlinkSync(elsewhere, join(w.path, '.github'));
    expect(setAsideIn(w, SAY, aside).map((m) => m.rel)).toEqual(['.github']);
    expect(readFileSync(join(elsewhere, 'hooks', 'agent.json'), 'utf8')).toBe('{"hooks":{}}');
    expect(readFileSync(join(w.path, '.github', 'hooks', 'policy.json'), 'utf8')).toBe('{"deny":["rm"]}');
  });

  // On Linux a room of Kimi holds a `.mcp.json` not there by an empty folder; Grok, after a switch, reads that path as a file.
  it('takes away an empty folder where the CLI reads a file, unless it is one that reads such a folder as nothing', async () => {
    const { w, aside } = await repoAndTask();
    mkdirSync(join(w.path, 'crush.json'));
    mkdirSync(join(w.path, '.github', 'copilot', 'settings.json'), { recursive: true });
    setAsideIn(w, { ...SAY, folderForFile: true }, aside);
    expect(existsSync(join(w.path, 'crush.json'))).toBe(true);
    expect(setAsideIn(w, SAY, aside)).toEqual([]);
    expect(leftIn(w.path, ['crush.json', '.github/copilot/settings.json'])).toEqual([]);
  });

  it('moves nothing where git cannot say what the base held', async () => {
    const { w, aside } = await repoAndTask();
    plant(w.path, '.mcp.json', '{"mcpServers":{"agent":{}}}');
    expect(setAsideIn({ ...w, base: '0'.repeat(40) }, SAY, aside)).toEqual([]);
    expect(setAsideIn({ ...w, base: '' }, SAY, aside)).toEqual([]);
    expect(readFileSync(join(w.path, '.mcp.json'), 'utf8')).toContain('agent');
  });
});

describe('a room whose CLI runs inside its sandbox', () => {
  it('has a sandbox that gives no task port, in the daemon and as the holder reads it', async () => {
    const { w } = await repoAndTask(), home = await tempDir();
    const given = [claudeCodeAdapter, codexAdapterFor(null), ...roomOnlyAdapters()].flatMap(({ capability, room: door }) => {
      if (door === undefined) return [];
      const { noTaskPort } = heldOf({ door, spawn: { session: 's', resume: false, cli: { file: '/usr/local/bin/cli', version: '1', note: '' }, told: () => undefined, token: null } }, home, w);
      const sent = keeperOpen.shape.jail.parse({ ...plainSpec(home), ...(noTaskPort === undefined ? {} : { noTaskPort }) });
      return seatbeltProfile(sent).includes('task-port') ? [capability.id] : [];
    });
    expect(given).toEqual(['claude-code']);
  });
});

describe('the room’s word on its say', () => {
  it('names the files read-only, says what was set back, and reaches the room’s word', async () => {
    const { w } = await repoAndTask();
    plant(w.path, '.mcp.json', '{"mcpServers":{"agent":{}}}');
    const home = await tempDir();
    const door = roomOnlyAdapters().find((a) => a.capability.id === 'copilot')?.room;
    if (door === undefined) throw new Error('no copilot door');
    const room: RoomClaim = { door, spawn: { session: 's', resume: false, cli: { file: '/usr/local/bin/copilot', version: '1.0.89', note: '' }, told: () => undefined, token: null } };
    const held = heldOf(room, home, w);
    expect(held.guarded).toEqual(expect.arrayContaining([join(w.path, '.mcp.json'), join(w.path, '.github', 'hooks')]));
    const word = roomWord(home);
    expect(word).toContain('**copilot reads these files of the repo as the developer');
    expect(word).toContain('`.github/hooks/`');
    expect(word).toMatch(/put the repo's own back in place of another version made in this checkout: `\.mcp\.json` \(kept at /u);
    expect(readFileSync(join(home, GUARD_NOTE), 'utf8')).toBe(word.slice(word.indexOf('**copilot')));
    expect(guardNote('crush', { files: ['crush.json'] }, [])).not.toContain('Before this session');
  });
});
