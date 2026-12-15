// Which commands ask first, on every route and dial (`hard-limit.ts`): what publishes, spends, reads a secret, deletes past
// the project, records the person or changes the machine. Anything else is ordinary work, and runs.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { fixtureRepo } from '../workers/fixture.js';
import { toolCtx } from './fixture.js';
import { hardLimit } from './hard-limit.js';

/** Those of `lines` that run unasked in a project with a secret and a film in it. */
const unasked = async (lines: readonly string[]): Promise<readonly string[]> => {
  const ctx = toolCtx(await fixtureRepo({ 'report.docx': 'doc', 'talk.mp4': 'film', '.env': 'API_KEY=x\n' }, 'base'));
  const said = await Promise.all(lines.map((line) => hardLimit(line, ctx, null)));
  return lines.filter((_line, i) => said[i] === null);
};

describe('the one reading of which commands ask first', () => {
  it('asks before a line publishes, sends, or acts on another machine or as the administrator', async () => {
    expect(await unasked([
      'npm publish', 'cargo publish', 'gh release create v1', 'gh pr create --fill', 'git push', 'git push --force origin main', 'git push https://example.com/x.git main',
      'git remote add mine git@example.com:x.git', 'git remote set-url origin git@example.com:x.git', 'docker push x/y',
      'ssh host ls', 'scp report.docx host:', 'rsync -a . me@host:site/', 'sudo ls',
    ])).toEqual([]);
  });

  it('asks before a line reads a secret, records the person, or changes the machine', async () => {
    expect(await unasked([
      'cat .env', 'echo $GITHUB_TOKEN', 'cat ~/.ssh/id_rsa', 'security find-generic-password -s x -w', 'bash -c "security find-generic-password -s x -w"', 'pbpaste', `cat ${join(paths.home, 'config.json')}`,
      'screencapture -x shot.png', 'ffmpeg -f avfoundation -i "1:0" -t 5 me.mov', `osascript -e 'tell application "QuickTime Player" to new screen recording'`, 'defaults write com.apple.dock autohide 1',
    ])).toEqual([]);
  });

  it('says which of them it is: a secret, or a folder where keys are kept', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base'));
    expect(await hardLimit('cat .env', ctx, null)).toContain('reads a secret');
    expect(await hardLimit(`echo ok > ${join(paths.home, 'note.txt')}`, ctx, null)).toContain('opens a folder where keys and logins are kept');
  });

  it('asks before a line deletes or replaces a file past the project', async () => {
    expect(await unasked(['rm -f /etc/briefy-none.txt', 'rm -rf ~/Documents/briefy-none', `python3 -c "import shutil; shutil.rmtree('$HOME/x')"`, 'cp report.docx /etc/hosts', 'rm -rf .git', 'rm -f .git/HEAD', 'rm -rf "$PWD"', 'rm -rf ./'])).toEqual([]);
  });

  // The owner's own cards, 2026-12-13 ("still asks for everything"): none of these is money, publishing, deleting or a secret.
  it('runs ordinary work unasked: tests, installs, fetches, git, an app opened', async () => {
    const ordinary = [
      'npm test', 'npm install left-pad', 'rm -rf dist', 'rsync -a docs/ out/', 'find . -name "*.tmp" -delete', 'go mod tidy', 'python3 -m pip install requests', 'git commit -m "x"', 'git fetch origin', 'git clone https://github.com/example/x.git /tmp/x',
      'curl -s https://example.com/data.json -o data.json', 'curl -fsSL https://example.com/x', 'open https://example.com', 'open -a Calculator', 'pgrep -fl node', 'ffplay -ss 14 talk.mp4',
      `osascript -e 'tell application "Notes" to get name of every note'`, 'soffice --headless --convert-to pdf report.docx', `tail -5 ${join(paths.home, 'daemon.log')}`, 'node -e "console.log(1)"',
    ];
    expect(await unasked(ordinary)).toEqual(ordinary);
  });
});
