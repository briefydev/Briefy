// Which commands ask first, on every route and dial (`hard-limit.ts`): what publishes, reads a secret, deletes past the
// project or changes the machine. Anything else is ordinary work, and runs.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import { quoted } from '../core/shell.js';
import { fixtureRepo } from '../workers/fixture.js';
import * as folders from '../workers/named-folders.js';
import { toolCtx } from './fixture.js';
import { chatPictures, picturesOf } from '../workers/scratch.js';
import { hardLimit, lineLimit, UNREAD_LINE } from './hard-limit.js';
import { takesYours } from './yours.js';
import { MARKED_CLI } from '../workers/adapter.js';
import { useKeptOut } from '../core/secrets.js';
import { inQuestion, learnKeptOut } from '../workers/kept-out.js';
import { namesBeingAsked, SETTING, TOKEN } from '../workers/kept-out-fixture.js';

/** Those of `lines` that run unasked in a project with a secret and a film in it. */
const unasked = async (lines: readonly string[]): Promise<readonly string[]> => {
  const ctx = toolCtx(await fixtureRepo({ 'report.docx': 'doc', 'talk.mp4': 'film', '.env': 'API_KEY=x\n' }, 'base'));
  const said = await Promise.all(lines.map((line) => hardLimit(line, ctx, null)));
  return lines.filter((_line, i) => said[i] === null);
};

/** A command that applies a patch deleting `name`. */
const patch = (name: string): string => `apply_patch <<'EOF'\n*** Begin Patch\n  *** Delete File: ${name}\n*** End Patch\nEOF`;

describe('the one reading of which commands ask first', () => {
  afterEach(async () => { vi.unstubAllEnvs(); await learnKeptOut({}); });
  it('asks before a line publishes, sends, or acts on another machine or as the administrator', async () => {
    expect(await unasked([
      'npm publish', 'cargo publish', 'gh release create v1', 'gh pr create --fill', 'git push', 'git push --force origin main', 'git push https://example.com/x.git main',
      'git send-pack git@example.com:x.git main', 'git http-push https://example.com/x.git main', 'git svn dcommit', 'git p4 submit',
      'git send-email 0001.patch', 'git imap-send', 'git -C /tmp cvsexportcommit -c HEAD', 'git remote add mine git@example.com:x.git', 'git remote set-url origin git@example.com:x.git', 'docker push x/y',
      'ssh host ls', 'scp report.docx host:', 'rsync -a . me@host:site/', 'sudo ls',
    ])).toEqual([]);
  });

  it('asks before a line posts on GitHub, in the user’s own session too, and not before one that looks', async () => {
    const writes = [
      'gh pr comment 5 --body hi', 'gh pr merge 5 --squash', 'gh pr edit 5 --title x', 'gh pr review 5 --approve', 'gh pr close 5', 'gh pr reopen 5', 'gh pr ready 5', 'gh pr new --fill', 'gh pr -R o/r comment 5 -b hi', 'gh pr update-branch 5',
      'gh issue comment 5 -b hi', 'gh issue close 5', 'gh issue edit 5 --add-label bug', 'gh issue delete 5 --yes', 'gh issue transfer 5 o/r', 'gh issue develop 5 --name x', 'gh discussion comment 5 -b hi', 'gh gist edit abc a.md', 'gh skill publish', 'gh skill publish ./skills --tag v1', 'gh skill publish --dry-run=false',
      'gh repo edit --visibility public', 'gh repo delete o/r --yes', 'gh repo fork o/r', 'gh repo sync me/r', 'gh repo deploy-key add key.pub',
      'gh api -X DELETE repos/o/r/git/refs/heads/x', 'gh api repos/o/r --method=PATCH', 'gh api -iXPUT repos/o/r/pulls/5/merge', 'gh api repos/o/r/issues/5/comments -f body=hi', 'gh api repos/o/r/issues/5/comments -Fbody=@a.md', 'gh api repos/o/r/issues --input a.json', 'gh api -X "$METHOD" repos/o/r',
      "gh api graphql -f query='mutation { addStar(input: {starrableId: \"x\"}) { clientMutationId } }'", 'gh api graphql -F query=@a.graphql',
    ];
    const looks = [
      'gh pr list', 'gh pr diff 5', 'gh pr checkout 5', 'gh pr -R o/r view 5', 'gh pr view 5 --comments', 'gh issue list --search "comment"', 'gh issue develop 5 --list', 'gh discussion view 5', 'gh gist view abc', 'gh release view v1',
      'gh repo view o/r', 'gh repo clone o/r', 'gh repo sync', 'gh repo deploy-key list', 'gh run view 7 --log', 'gh workflow run ci.yml --ref x', 'gh skill publish --dry-run', 'gh skill list',
      'gh api repos/o/r/pulls --paginate --jq ".[] | .number"', 'gh api -X GET search/issues -f q=x', 'gh api --method get repos/o/r', 'gh api -H "Accept: application/json" repos/o/r',
      "gh api graphql -F number=5 -f query='query($number: Int!) { viewer { login } }'", "gh api graphql -f query='{ viewer { login } }'",
      'grep -rn "gh pr merge" docs', 'git commit -m "gh pr comment asks first"',
    ];
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base'));
    for (const run of [{}, { asYou: true }] as const) {
      const said = (lines: readonly string[]): Promise<readonly (string | null)[]> => Promise.all(lines.map((line) => hardLimit(line, ctx, null, run)));
      expect((await said(writes)).map((why, i) => [writes[i], why])).toEqual(writes.map((line) => [line, 'it publishes']));
      expect((await said(looks)).map((why, i) => [looks[i], why])).toEqual(looks.map((line) => [line, null]));
    }
  });

  it('asks before a line publishes through a coding CLI’s own command, and says where its commits were not read for secrets or it can spend money', async () => {
    const unchecked = 'Briefy could not check these commits for secrets. It publishes';
    const pushes = [
      'qwen autofix-pr push 5', '/opt/bin/qwen autofix-pr push 5', 'npx @qwen-code/qwen-code autofix-pr push 5', 'npx -y @qwen-code/qwen-code@0.31.1 autofix-pr push 5', "sh -c 'qwen autofix-pr push 5'", 'npm test && qwen autofix-pr push 5', 'git push && qwen autofix-pr push 5', 'qwen autofix-pr push 5 && git push', "git push && sh -c 'qwen autofix-pr push 5'",
      'qwen --debug autofix-pr push 5', 'qwen -m some-model autofix-pr push 5', 'qwen autofix-pr round-finish 5 plan.json', 'qwen autofix-pr round-finish 5 plan.json --no-post', 'qwen autofix-pr round-finish 5 plan.json --skip-push=false', 'qwen autofix-pr round-finish 5 plan.json --skip-push false',
    ];
    const posts = [
      'qwen autofix-pr round-finish 5 plan.json --skip-push', 'qwen autofix-pr reply 5 plan.json', 'qwen review submit --pr 5 --repo o/r --review a.json', 'qwen review publish-assets --pr 5 --out a.json',
      'kilo github run', 'kilocode github run --event e.json', 'npx @kilocode/cli github run', 'opencode github run', 'npx opencode-ai@1.19.6 github run', 'kilo run --share hi', 'opencode run --share hi', 'kilo run --share --no-share hi', 'copilot -p hi --share-gist', 'npx @github/copilot -p hi --share-gist',
      "copilot /delegate 'fix the parser'", 'copilot /share gist', "copilot /share 'link'", 'copilot /share gist research', 'copilot /export gist', 'copilot /share some-new-word', 'copilot /remote on',
      'copilot /pr create', "copilot /pr 'create with a short title'", 'copilot /pr auto', 'copilot /pr automerge', 'copilot /pr agentmerge', 'copilot /pr fix ci', 'copilot /collect-debug-logs gist', 'copilot /collect-debug-logs share a.zip',
    ];
    const asksNothing = [
      'qwen autofix-pr status 5', 'qwen autofix-pr no-such-word 5', 'qwen autofix-pr reply 5 plan.json --no-post', 'qwen autofix-pr round-finish 5 plan.json --skip-push --no-post', 'qwen review submit --pr 5 --dry-run', 'qwen -p push', 'qwen',
      'kilo github install', 'kilo run hi', 'opencode run hi', 'copilot -p hi --share=a.md', 'copilot /share', 'copilot /share file session a.md', "copilot /share 'html a.html'", 'copilot /share off', 'copilot /share link off', 'copilot /remote', 'copilot /remote off', 'copilot /pr', 'copilot /pr view web', 'copilot /collect-debug-logs file a.zip', 'grep -rn "qwen autofix-pr push" docs', 'git commit -m "qwen autofix-pr push asks first"',
    ];
    const bills = [`${MARKED_CLI.program} ultrareview 5`, `${MARKED_CLI.program} ultrareview 5 --post --no-post`], both = [`${MARKED_CLI.program} ultrareview 5 --post`, `npx ${MARKED_CLI.pkg} ultrareview 5 --json --post`];
    const expected = [...bills.map((line) => [line, 'it can spend money']), ...both.map((line) => [line, 'it posts what others can read, and it can spend money']), ...pushes.map((line) => [line, unchecked]), ...posts.map((line) => [line, 'it posts what others can read']), ['git push', 'it publishes'], ...asksNothing.map((line) => [line, null])];
    const place = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base'));
    for (const asYou of [{}, { asYou: true }] as const) {
      expect(await Promise.all([...bills, ...both, ...pushes, ...posts, 'git push', ...asksNothing].map(async (line) => [line, await hardLimit(line, place, null, asYou)]))).toEqual(expected);
    }
  });

  it('says all that a line does through the CLIs’ own commands and git, in one sentence', async () => {
    const place = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base')), bill = `${MARKED_CLI.program} ultrareview 5`, gist = 'copilot -p hi --share-gist', push = 'qwen autofix-pr push 5';
    const unchecked = 'Briefy could not check these commits for secrets. It publishes', posts = 'it posts what others can read', spends = 'it can spend money';
    const mixed = [
      [['git push', bill], `it publishes, and ${spends}`], [[bill, gist], `${posts}, and ${spends}`], [['git push', gist], `it publishes, and ${posts}`],
      [[push, bill], `${unchecked}, and ${spends}`], [['git push', push, gist, bill], `${unchecked}, and ${posts}, and ${spends}`],
    ] as const;
    for (const [lines, why] of mixed) for (const line of [lines.join(' && '), lines.toReversed().join(' && ')]) expect(await hardLimit(line, place, null), line).toBe(why);
  });

  it('asks nothing of a coding CLI’s own command in the chat’s sandbox', async () => {
    const place = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base'));
    for (const line of ['qwen autofix-pr push 5', 'copilot -p hi --share-gist', `${MARKED_CLI.program} ultrareview 5`]) expect(await hardLimit(line, place, null, { jailed: true }), line).toBeNull();
  });

  it('keeps every other reason of a line that publishes through a coding CLI’s own command', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base')), push = 'qwen autofix-pr push 5';
    const others = [['cat .env', 'it reads a secret'], [`ls ${paths.home}`, 'it opens Briefy’s own settings and records'], ['diskutil eraseDisk JHFS+ X disk9', 'it reaches the machine’s settings or clipboard']] as const;
    for (const [line, why] of others) expect([await hardLimit(`${line} && ${push}`, ctx, null), await hardLimit(`${push} && ${line}`, ctx, null)], line).toEqual([why, why]);
    expect(await hardLimit(`rm -f /etc/hosts && ${push}`, ctx, null)).toMatch(/^it deletes or replaces a file of yours/u);
    expect(await hardLimit(`sudo ${push}`, ctx, null)).toBe('it runs as the administrator');
  });

  it('reads a secret’s name from every folder a line works in', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base')), beside = await fixtureRepo({ '.env': 'API_KEY=x\n', 'my notes/.env': 'API_KEY=x\n', 'a.md': 'x\n' }, 'base');
    const said = await Promise.all([`cd ${beside} && cat .env`, `cd ${beside}; cd 'my notes' && cat .env`, `sh -c 'cd ${beside} && cat .env'`, `cd ${beside} && cat a.md`, 'cat .env', 'cd .. && cat .env'].map((line) => hardLimit(line, ctx, null)));
    expect(said).toEqual(['it reads a secret', 'it reads a secret', 'it reads a secret', null, null, null]);
    const inside = toolCtx(await fixtureRepo({ 'sub/.env': 'API_KEY=x\n' }, 'base'));
    expect(await hardLimit(`(cd ${beside}); cd sub && cat .env`, inside, null)).toBe('it reads a secret');
    expect(await hardLimit('cd sub && cat .env', inside, null)).toBe('it reads a secret');
  });

  it('asks nothing for the many folders a line works in, and reads each of them', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n', 'p9/.env': 'API_KEY=x\n', 'p0/p1/p2/p3/p4/p5/p6/.env': 'API_KEY=x\n' }, 'base'));
    const each = (count: number, line: (dir: string) => string): string => Array.from({ length: count }, (_, i) => line(`p${String(i)}`)).join('; ');
    for (const line of [each(6, (dir) => `(cd ${dir} && npm test)`), each(40, (dir) => `(cd ${dir} && npm test)`), each(6, (dir) => `cd ${dir}`)]) expect(await hardLimit(line, ctx, null)).toBeNull();
    for (const line of [each(10, (dir) => `(cd ${dir}; cat .env)`), each(10, (dir) => `cd ${dir}; cat .env; cd ..`), `${each(7, (dir) => `cd ${dir}`)}; cat .env`]) expect(await hardLimit(line, ctx, null)).toBe('it reads a secret');
  });

  it('keeps a folder entered in brackets to the brackets', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a/b/.env': 'API_KEY=x\n', 'a/c.md': 'x\n' }, 'base'));
    expect(await Promise.all(['(cd a); cd b && cat .env', '(cd a; cd b && cat .env)', '{ cd a/b && cat .env; }'].map((line) => hardLimit(line, ctx, null)))).toEqual([null, 'it reads a secret', 'it reads a secret']);
  });

  it('asks before a push or a publish behind a quote in a substitution, a group, a loop, a wrapper or a flag', async () => {
    expect(await unasked([
      `git commit -m "$(cat <<'EOF'\nfix 2" padding\nEOF\n)" && git push && echo "pushed"`, `echo "$(cd "$(git rev-parse --show-toplevel)" && git push)"`,
      '{ git push; }', 'while ! git push; do sleep 1; done', 'git log | xargs -n1 git push', 'env -i gh pr create',
      'npm --tag beta publish', 'npm -w packages/core publish', 'pnpm --filter core publish', 'cargo +nightly publish',
    ])).toEqual([]);
    // A line the scan cannot read whole may hide one.
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base'));
    expect(await hardLimit('echo "$(echo ")"', ctx, null)).toBe(UNREAD_LINE);
  });

  it('asks before a line reads a secret or the keychain, opens a file where keys are kept, or names Briefy’s own home with no wall', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-held-key-value-0123456789');
    expect(await unasked([
      'cat .env', ['echo $', 'OPENAI_API_KEY'].join(''), 'cat ~/.ssh/id_rsa', 'cat ~/.zshrc', 'cat ~/.cargo/credentials.toml', 'cat ~/.cargo/config.toml', 'cat ~/.npmrc', 'cat ~/.config/gh/hosts.yml', 'cat ~/.docker/config.json', 'cat ~/.netrc', 'sed -i "" s/a/b/ ~/.zshrc', 'security find-generic-password -s x -w', 'bash -c "security find-generic-password -s x -w"',
      `cat ${join(paths.home, 'config.json')}`, `bash -c "ls ${paths.home}"`, `sqlite3 ${paths.db} .tables`, `echo x >> ${join(paths.home, 'config.json')}`,
      // The machine's settings and the clipboard, left as they were: nothing else stands before the three that destroy.
      'pbpaste', 'defaults write com.apple.dock autohide 1', 'crontab -r', 'diskutil eraseDisk JHFS+ X disk9', 'defaults delete com.apple.dock',
    ])).toEqual([]);
  });

  // The owner, 2026-12-16: a screenshot is no money, publishing, deletion or secret, and was a card on full-auto. A line
  // that names a folder of keys and opens nothing in it was one too: `ls ~/.ssh`, a line added to `~/.zshrc`.
  it('asks nothing for a screenshot, or a folder of keys only named', async () => {
    // The card of 2026-12-16: a Python program fed on a heredoc whose text held `rm -rf` in quotes and in backticks.
    const edits = "python3 - <<'E'\ns = '''const lines = ['sudo ls', `rm -rf ${other}`, 'rm -f /etc/hosts'];'''\nopen('a.test.ts', 'w').write(s)\nE";
    expect(await unasked([edits, `cd src && ${edits}`])).toEqual([edits, `cd src && ${edits}`]);
    const free = [
      'screencapture -x shot.png', 'ffmpeg -f avfoundation -i "1:0" -t 5 me.mov', 'defaults read com.apple.dock',
      'grep -n "a|screencapture|b" report.docx', 'ls ~/.ssh', 'ls -la ~/.zshrc ~/.gnupg', 'test -d ~/.aws', 'echo "alias k=kubectl" >> ~/.zshrc',
    ];
    expect(await unasked(free)).toEqual(free);
  });

  // 2026-12-16: an edit script that said `.env`, `grep "git push"`, `npm run security`: sixteen of these were each a card.
  it('reads what a line runs, never what its text says, inside quotes, a heredoc or a name', async () => {
    const ordinary = [
      'grep -rn "git push" src', 'echo "then run git push"', 'git commit -m "git push asks first"', 'git commit -am "stop reading .env"', 'git log --grep="npm publish"', 'rg "npm publish|sudo" docs',
      "cat > notes.md <<'E'\nRun git push, then npm publish. Never sudo. Keep .env out.\nE", "python3 - <<'E'\nt='cat .env'\nopen('a.md','w').write(t)\nE", "python3 - <<'E'\np='.env'\nE", "node -e \"console.log('git push')\"", "cat >> a.md <<'E'\necho $GITHUB_TOKEN\nE",
      "python3 - <<'E' 3<<'F'\np='.env'\nE\nRun git push, don't ask.\nF",
      'sed -i "" "s/ssh/mosh/" a.md', 'git diff | grep security', 'ls docs/security', 'git add security scutil', 'npm run security', 'cd ssh && ls', 'git checkout -b ssh', 'python3 -c "print(1)" # sudo', 'npx vitest run src/push.test.ts', 'gh pr view 3', 'gh pr checks 70', 'gh api repos/x/y', 'curl -s https://example.com/a.json', 'curl -s localhost:3000/pay', 'npm run checkout', 'curl -d amount=4 https://pay.example.com/v1/charge', 'git stash push -m x',
      'psql $DATABASE_URL -c "select 1"', 'npm run dev', 'docker compose up -d', 'kill 123', 'open index.html',
      // Words every object has, which no table of programs may answer for.
      'grep -rn constructor src', 'grep -rn toString src', 'rg -n __proto__ src lib', 'rg valueOf src | grep hasOwnProperty', 'toString a.md', 'git constructor',
    ];
    expect(await unasked(ordinary)).toEqual(ordinary);
    const theirs = ["cat <<'E' 3<<'F'\na\nE\nit's b\nF\ngit push", "bash <<'E' 3<<'F'\nls\nE\ngit push\nF", "cat <<'E' 3<<F\na\nE\n$(cat .env)\nF", "cat <<'E' \"$(cat <<'F'\nf\nF\ngit push)\"\ne\nE", "bash <<'E'\ngit push\nE", "sh <<E\ncat .env\nE", 'x=1 git push', 'cd a && git push', 'bash -c "git push"', 'echo "$(cat .env)"', 'cat <<E\n$(cat .env)\nE', 'npm publish', 'sudo ls', "cat .env <<'E'\nE", "ssh host <<'E'\nls\nE", 'echo hi | sudo tee /etc/x', 'env A=1 sudo ls', 'xargs git push', 'time git push', "eval 'git push'", 'git push --no-verify', 'security find-generic-password -s x -w', 'timeout 5 ssh h ls', 'source .env'];
    expect(await unasked(theirs)).toEqual([]);
  });

  it('asks nothing for a dot folder the user named, in the sandbox alone, and still asks for the one beside it', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.txt': 'x\n' }, 'base')), KEPT = 'it opens a folder where keys and logins are kept';
    const named = vi.spyOn(folders, 'namedFolders').mockReturnValue([join(homedir(), '.kit')]);
    try {
      expect(await Promise.all(['cat ~/.kit/data', 'cat ~/.kits/data', 'cat ~/.ssh/config'].map((line) => hardLimit(line, ctx, null, { jailed: true })))).toEqual([null, KEPT, KEPT]);
      expect(await hardLimit('cat ~/.kit/data', ctx, null)).toBe(KEPT);
    } finally { named.mockRestore(); }
    expect(await hardLimit('cat ~/.kit/data', ctx, null, { jailed: true })).toBe(KEPT);
  });

  it('says which of them it is: a secret, a folder where keys are kept, or Briefy’s own home', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base'));
    expect(await hardLimit('cat .env', ctx, null)).toBe('it reads a secret');
    // A password has no format: a value of the person's environment no worker is given is one by where it came from.
    await learnKeptOut({ PATH: '/usr/bin:/bin', DB_PASSWORD: 'correct-Horse-9-battery-staple' });
    expect(await hardLimit('psql postgres://admin:correct-Horse-9-battery-staple@db.example.com/app', ctx, null)).toBe('it reads a secret');
    useKeptOut([]);
    expect(await hardLimit('cat ~/.zshrc', ctx, null)).toBe('it opens a folder where keys and logins are kept');
    const own = `echo ok >> ${join(paths.home, 'note.txt')}`;
    expect(await hardLimit(own, ctx, null)).toBe('it opens Briefy’s own settings and records');
    // The pictures its own browser goals took are the chat's to read; another task's are not.
    expect(await Promise.all([chatPictures(), picturesOf('/wt/other')].map((dir) => hardLimit(`cat ${join(dir, 'a.jpg')}`, ctx, null)))).toEqual([null, 'it opens Briefy’s own settings and records']);
    // In the chat's sandbox (`sandbox.ts`) that home takes no write, so a line that names it asks nothing.
    expect(await hardLimit(own, ctx, null, { jailed: true })).toBeNull();
  });

  it.each([{ jailed: true }, { asYou: true }] as const)('lets a line run as %j read the session’s own long outputs, and nothing beside them', async (where) => {
    const ctx = toolCtx(await fixtureRepo({ 'a.txt': 'x' }, 'base')), session = join(homedir(), '.some-cli', 'projects', 'p', 's1'), saved = join(session, 'tool-results');
    const said = (line: string, run: Parameters<typeof hardLimit>[3] = { ...where, saved }): Promise<string | null> => hardLimit(line, ctx, null, run);
    expect(await Promise.all([`grep -n word ${join(saved, 'b1.txt')}`, `tail -5 ${join(saved, 'b1.txt')} | sort`, `sh -c 'cat ${join(saved, 'b1.txt')}'`].map((line) => said(line)))).toEqual([null, null, null]);
    const closed = [`${session}.jsonl`, join(session, 'other.txt'), join(homedir(), '.some-cli', 'projects', 'p', 's2', 'tool-results', 'b2.txt'), join(saved, '..', '..', 's3.jsonl'), join(homedir(), '.some-cli', 'settings.json')];
    for (const file of closed) expect(await said(`cat ${file}`), file).toBe('it opens a folder where keys and logins are kept');
    expect(await said(`cat ${join(saved, 'b1.txt')} ${closed[0] ?? ''}`)).toBe('it opens a folder where keys and logins are kept');
    // Elsewhere with no sandbox, the line asks as before.
    expect(await said(`cat ${join(saved, 'b1.txt')}`, { saved })).toBe('it opens a folder where keys and logins are kept');
  });

  it('decides a read of a variable still being asked about on the answer, not before it', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base')), { answer } = await namesBeingAsked('openai-api:limit');
    const read = Promise.all([SETTING, TOKEN].map((name) => hardLimit(['echo $', name].join(''), ctx, null)));
    expect([await hardLimit('ls', ctx, null), inQuestion(SETTING)]).toEqual([null, true]);
    answer();
    expect(await read).toEqual([null, 'it reads a secret']);
  });

  it('says why a variable no one answered for holds a line once it does, not before', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base')), { answer, said } = await namesBeingAsked('openai-api:silent', '{}');
    answer();
    await vi.waitFor(() => { expect(inQuestion(SETTING)).toBe(false); });
    expect([await hardLimit('ls', ctx, null), said]).toEqual([null, []]);
    expect(await hardLimit(['echo $', SETTING].join(''), ctx, null)).toBe('it reads a secret');
    expect(said.map((line) => line.includes(`${SETTING} may hold a secret, and openai-api:silent gave no answer for it`))).toEqual([true]);
  });

  it('waits on no answer for a read that is of no variable in question, and stops waiting with the turn', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base')), stop = new AbortController(), line = ['echo $', SETTING].join('');
    await namesBeingAsked('openai-api:stop');
    expect(await hardLimit('cat .env', ctx, null)).toBe('it reads a secret');
    const read = hardLimit(line, { ...ctx, signal: stop.signal }, null);
    stop.abort();
    expect([await read, inQuestion(SETTING)]).toEqual(['it reads a secret', true]);
  });

  // In the chat's sandbox the code-host door refuses a publish at the request: no word of one is read, an unreadable
  // line's either. What the sandbox does not decide still asks there.
  it('reads no publish off a line that runs in the chat’s sandbox, and every other limit as before', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base'));
    const publishing = ['git push', 'npm publish', 'gh repo create x --public', "bash -c 'git push'", 'git push "unclosed'];
    expect(await Promise.all(publishing.map((line) => hardLimit(line, ctx, null)))).not.toContain(null);
    expect(await Promise.all(publishing.map((line) => hardLimit(line, ctx, null, { jailed: true })))).toEqual(publishing.map(() => null));
    expect(await Promise.all(['cat .env', 'sudo ls', 'git push && cat .env'].map((line) => hardLimit(line, ctx, null, { jailed: true })))).toEqual(['it reads a secret', 'it runs as the administrator', 'it reads a secret']);
  });

  it('asks in a session with no sandbox before a line opens a key or a token in Briefy’s home, and at nothing else in it', async () => {
    const ctx = toolCtx(await fixtureRepo({ 'a.txt': 'a\n' }, 'base')), at = (name: string): string => `cat ${quoted(join(paths.home, name))}`;
    const asked = (names: readonly string[], own: { readonly own?: 'open' }): Promise<readonly (string | null)[]> => Promise.all(names.map((name) => lineLimit(at(name), ctx, { temp: null, since: 0, asYou: true, ...own })));
    const kept = ['config.json', 'browser-key.json', 'mcp/one.json', 'tool-owners/one.json', 'rooms-v6.token', 'rooms-v5.token', 'device/helper.token', 'mcp-servers/1-one.json'], plain = ['notes.txt', 'device/helper.apk', 'vendor/tab-1/config.json'];
    expect(await asked(kept, { own: 'open' })).toEqual(kept.map(() => 'it reads a secret'));
    expect(await asked(plain, { own: 'open' })).toEqual(plain.map(() => null));
    expect(await asked([...kept, ...plain], {})).toEqual([...kept, ...plain].map(() => 'it opens Briefy’s own settings and records'));
  });

  // The person's own launch: the CLI's own permission mode asks there, as in a plain terminal.
  it('reads only a publish, a secret and a deletion off a line that runs as the person', async () => {
    const ctx = toolCtx(await fixtureRepo({ '.env': 'API_KEY=x\n' }, 'base')), said = (lines: readonly string[]): Promise<readonly (string | null)[]> => Promise.all(lines.map((line) => hardLimit(line, ctx, null, { asYou: true })));
    const theCli = ['sudo ls', 'ssh host ls', 'scp a.txt host:', 'rsync -a . me@host:site/', 'pbpaste', 'crontab -l', 'defaults write com.apple.dock autohide 1', 'defaults delete com.apple.dock', 'crontab -r', 'diskutil list', 'diskutil apfs list', 'git remote add mine git@example.com:x.git', 'git remote set-url origin git@example.com:x.git', 'git stash drop', 'echo "$(echo ")"'];
    expect(await said(theCli)).toEqual(theCli.map(() => null));
    expect(await Promise.all(theCli.map((line) => hardLimit(line, ctx, null)))).not.toContain(null);
    const open = (line: string): Promise<string | null> => lineLimit(line, ctx, { temp: null, since: 0, asYou: true, own: 'open' });
    expect(await Promise.all(theCli.map(async (line) => ((await open(line)) === null ? [] : [line])))).toEqual(theCli.map((line) => (line === 'git stash drop' ? [line] : [])));
    // Behind a program that is the CLI's to ask about, each still asks for what it is.
    expect(await said(['git push', 'sudo git push', 'npm publish', 'git remote add mine x && git push', 'cat .env', 'sudo cat .env', 'security find-generic-password -s x -w'])).toEqual(['it publishes', 'it publishes', 'it publishes', 'it publishes', 'it reads a secret', 'it reads a secret', 'it reads the keychain']);
    expect(await said(['rm -f /etc/hosts', 'sudo rm -f /etc/hosts', `ls ${paths.home}`])).toEqual([expect.stringMatching(/^it deletes or replaces a file of yours/u), expect.stringMatching(/^it deletes or replaces a file of yours/u), 'it opens Briefy’s own settings and records']);
    expect(new Set(await said(['diskutil eraseDisk JHFS+ X disk9', 'sudo diskutil quiet erasevolume APFS X disk9s1', 'diskutil apfs deleteVolume disk9s1']))).toEqual(new Set(['it erases a disk']));
  });

  it('asks before a line deletes or replaces a file of yours past the project', async () => {
    expect(await unasked([
      'rm -f /etc/hosts', 'cp report.docx /etc/hosts', 'echo x > /etc/hosts', 'sed -i "" s/a/b/ /etc/hosts', 'cd /etc && rm -f hosts', 'D=/etc; rm -f "$D/hosts"', 'bash -c "rm -f /etc/hosts"', 'find /etc -name hosts -delete',
      'rm -rf ~', 'rm -rf ~/*', 'rm -rf "$HOME"', 'rm -rf /tmp/*', 'rm -rf .git', 'rm -f .git/HEAD', 'rm -rf "$PWD"', 'rm -rf ./', 'git stash drop',
    ])).toEqual([]);
  });

  // The read of 2026-12-16: a deletion whose place only the shell knows was taken for one that deletes nothing of yours.
  it('asks where a deletion may reach any place its line names, and where a line replaces files without saying so', async () => {
    expect(await unasked([
      'for d in /etc/hosts /etc/shells; do rm -rf "$d"; done', 'find /etc -name hosts | xargs rm -f', 'rm -f $(find /etc -name hosts)', 'find /etc -name hosts -exec /bin/rm {} +', 'find /etc -name hosts -exec sed -i "" s/a/b/ {} +',
      'cd /etc && git clean -fdx', 'git -C /etc reset --hard', 'cd /etc && unzip -o /tmp/a.zip', 'echo x &> /etc/hosts', 'rsync -a ./src/ /etc/', 'mv /etc/hosts /tmp/gone',
    ])).toEqual([]);
  });

  it('asks where a patch deletes files of yours, each in the folder its command runs in', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one' }, 'base');
    symlinkSync('/etc', join(dir, 'apply_patch_tests'));
    const said = async (line: string, from?: string): Promise<string | null> => lineLimit(line, { cwd: from ?? dir }, { temp: null, since: Date.now(), project: dir });
    expect(await said(`cd apply_patch_tests && ${patch('hosts')}`)).toMatch(/project: \S+\/apply_patch_tests\/hosts \(on disk/u);
    expect(await said(`echo "running apply_patch" && cd /etc && ${patch('hosts')}`)).toMatch(/project: \/etc\/hosts/u);
    expect(await said(`cd /etc && ${patch('hosts')}\ncd / && ${patch('etc/shells')}`)).toMatch(/\/etc\/hosts.*\/etc\/shells/u);
    expect(await said(patch('hosts'), '/etc')).toMatch(/project: \/etc\/hosts/u);
    expect([await said(patch('a.txt')), await said(patch('hosts')), await said(`echo ${patch('/etc/hosts').replace('apply_patch', 'x')}`)]).toEqual([null, null, null]);
  });

  it('reads a line in the folder it starts in, and keeps the project the only place whose files are its own', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one' }, 'base'), at = { temp: null, since: Date.now(), project: dir };
    expect(await lineLimit('rm -f hosts', { cwd: '/etc' }, at)).toMatch(/project: \/etc\/hosts/u);
    expect(await lineLimit(`rm -f ${join(dir, 'a.txt')}`, { cwd: '/etc' }, at)).toBeNull();
  });

  it('reads a home opened as the project as no project: nothing in it is kept for ^Z', async () => {
    expect(await takesYours(dirname(homedir()), `rm -rf ${basename(homedir())}`, { temp: null, since: Date.now() })).toEqual({ names: ['~'], unsure: false });
  });

  it('takes a quoted folder by its very name, whatever characters it has, for a deletion and a patch', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one' }, 'base'), folders = ['[slug]', '$id', '{a}', 'it\'s one'];
    const taken = await Promise.all(folders.map(async (folder) => {
      const at = join(dir, '.git', folder);
      mkdirSync(at);
      writeFileSync(join(at, 'page.tsx'), 'x');
      return Promise.all(['rm page.tsx', patch('page.tsx')].map(async (line) => (await takesYours(dir, `cd ${quoted(at)} && ${line}`, { temp: null, since: Date.now() + 1000 }))?.names));
    }));
    expect((await takesYours(dir, `cd "${join(dir, '.git', '[slug]')}" && rm page.tsx`, { temp: null, since: Date.now() + 1000 }))?.names).toEqual([expect.stringContaining(join('[slug]', 'page.tsx'))]);
    expect(taken).toEqual(folders.map((folder) => { const named: unknown = [expect.stringContaining(join(basename(dir), '.git', folder, 'page.tsx'))]; return [named, named]; }));
  });

  // The person says yes to a deletion: the card says of what, however long the command around it.
  it('names each file of yours a line would delete, says where a link leads, and says so where only the shell knows which', async () => {
    const dir = await fixtureRepo({ 'a.txt': 'one' }, 'base');
    symlinkSync('/etc', join(dir, 'link'));
    const etc = realpathSync('/etc'), named = (file: string): string => `/etc/${file}${etc === '/etc' ? '' : ` (on disk ${etc}/${file})`}`;
    const said = (line: string): Promise<string | null> => hardLimit(line, toolCtx(dir), null);
    expect(await said("python3 - <<'E'\nprint(1)\nE\nrm /etc/hosts /etc/shells")).toBe(`it deletes or replaces files of yours past the project: ${named('hosts')}, ${named('shells')}`);
    expect(await said('rm /etc/host*')).toBe(`it deletes or replaces a file of yours past the project: ${named('host*')}`);
    expect(await said('rm link/hosts')).toMatch(new RegExp(`past the project: \\S+/link/hosts \\(on disk ${etc}/hosts\\)$`, 'u'));
    expect(await said('for f in /etc/hosts /etc/shells; do rm "$f"; done')).toBe(`it may delete or replace files of yours past the project. Briefy cannot tell which; the command names ${named('hosts')}, ${named('shells')}`);
  });

  // 2026-12-16, the owner's till exam: two cards in one job, each for a copy of the project tried in a temp folder.
  it('asks nothing for work in temp, for what is only read, or for a place it cannot know', async () => {
    const free = [
      'cd $(mktemp -d) && cp -R src . && sed -i "" s/a/b/ a.js', 'd=$(mktemp -d) && cp -R src $d/ && cd $d && echo x > a.js && rm -f a.js', 'rm -rf /tmp/briefy-none/x', 'rm -rf "$TMPDIR/out"', 'for f in a b; do rm -f $f.wav; done', 'grep -rl x src | xargs sed -i "" s/a/b/', 'd=$(mktemp -d); cp -R /etc/hosts $d; rm -rf "$d"', 'for f in /etc/*.conf; do cp "$f" out/; done', 'git reset --hard', 'cd $(mktemp -d) && unzip -o a.zip',
      'cp /etc/hosts report.docx', 'ffmpeg -y -i /etc/hosts talk.mp4', 'find /etc -name hosts -exec grep x {} +', 'sed -i "" "/etc/d" report.docx', 'rm -f a.txt >/dev/null 2>&1', 'tee /dev/null < report.docx', 'unzip -o ~/Downloads/a.zip -d out',
      'cp -R src ~/', 'rm -f ~/briefy-none.txt', 'git commit -m "git stash drop asks"',
    ];
    expect(await unasked(free)).toEqual(free);
  });

  // The owner's own cards, 2026-12-13 ("still asks for everything"): none of these is money, publishing, deleting or a secret.
  it('runs ordinary work unasked: tests, installs, fetches, git, an app opened', async () => {
    // A variable counts by its value: one that holds no credential is no secret, whatever it is called.
    vi.stubEnv('GITHUB_TOKEN', 'not a credential');
    const ordinary = [
      'npm test', 'npm install left-pad', 'rm -rf dist', 'rsync -a docs/ out/', 'find . -name "*.tmp" -delete', 'go mod tidy', 'python3 -m pip install requests', 'git commit -m "x"', 'git fetch origin', 'git clone https://github.com/example/x.git /tmp/x',
      'curl -s https://example.com/data.json -o data.json', 'curl -fsSL https://example.com/x', 'open https://example.com', 'open -a Calculator', 'pgrep -fl node', 'ffplay -ss 14 talk.mp4',
      `osascript -e 'tell application "Notes" to get name of every note'`, 'soffice --headless --convert-to pdf report.docx', `tail -5 ${join(paths.home, 'daemon.log')}`, 'node -e "console.log(1)"',
      // Audit 28: a word in a command is no secret.
      'bun test token', 'git checkout token', ['echo $', 'GITHUB_TOKEN'].join(''),
    ];
    expect(await unasked(ordinary)).toEqual(ordinary);
  });
});
