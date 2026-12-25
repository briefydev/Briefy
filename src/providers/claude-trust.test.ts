import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { projectsRead } from './claude-trust.js';

it('has the CLI read the settings of a folder the user trusted in their own CLI, from its subfolders and worktrees too, and of no other', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trust-')));
  const yes = join(root, 'yes'), no = join(root, 'no'), tree = join(root, 'tree'), env = { CLAUDE_CONFIG_DIR: root };
  for (const dir of [join(yes, '.git'), join(yes, 'src'), join(no, '.git'), tree]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(tree, '.git'), `gitdir: ${yes}/.git/worktrees/tree\n`);
  expect(await projectsRead(yes, env)).toEqual([]);
  writeFileSync(join(root, '.claude.json'), JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true }, [yes]: { hasTrustDialogAccepted: true }, [no]: { hasTrustDialogAccepted: false } } }));
  expect(await Promise.all([yes, join(yes, 'src'), tree, no].map((dir) => projectsRead(dir, env)))).toEqual([[yes], [join(yes, 'src'), yes], [tree, yes], []]);
});
