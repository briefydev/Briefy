// What a line does is read off the line as it runs: the messages git and `gh` only keep taken out (task 8, 2026-11-15),
// and each plain word as the shell hands it (PR #229 follow-up). Everything a program runs, expands or reaches stays.
import { describe, expect, it } from 'vitest';
import { asRun, keptBy } from './shell-as-run.js';

const cases = (rows: readonly (readonly [string, string])[]): void => {
  for (const [line, own] of rows) expect([line, asRun(line)]).toEqual([line, own]);
};

describe('a message git or gh only keeps is taken out of the line', () => {
  it('takes out each spelling of a commit message, a tag’s and a PR’s', () => {
    cases([
      ['run: git commit -m "refuse gh pr checkout"', "run: git commit -m ''"],
      ["git commit -qm 'pay the invoice' -m \"send it: https://shop.example.com\"", "git commit -qm '' -m ''"],
      ['git -C /tmp/wt commit --message="deploy" --message "git push origin main"', "git -C /tmp/wt commit '' --message ''"],
      ['git tag -a v1 -m "npm publish"', "git tag -a v1 -m ''"],
      ['git stash push -m "ssh into prod"', "git stash push -m ''"],
      ['gh pr create --title "add checkout" --body "pay here"', "gh pr create --title '' --body ''"],
    ]);
  });

  it('takes out a body or a here-string the message is read from, and the cat idiom that prints one as written', () => {
    cases([
      ["git commit -F - <<'EOF' && git log -1\nrefuse gh pr checkout\nEOF", "git commit -F - <<'EOF' && git log -1\nEOF"],
      ['git commit -F- <<< "gh pr checkout"', "git commit -F- <<< ''"],
      ["git commit -m \"$(cat <<'EOF'\nrefuse \"gh pr checkout\", don't\nEOF\n)\" && git push", "git commit -m '' && git push"],
    ]);
  });

  it('reads a shell’s -c program as a line of its own, as the Codex CLI hands every command', () => {
    cases([
      ["/bin/zsh -lc 'git add a && git commit -m \"refuse gh pr checkout\"; git show'", "/bin/zsh -lc 'git add a && git commit -m '\\'''\\''; git show'"],
    ]);
  });

  it('keeps what the shell runs or expands, what is no message, and every other program’s words', () => {
    for (const line of [
      'git commit -m "$(git push)"',
      'git commit -m "key $API_KEY"',
      "git commit -m \"$(cat <<'EOF'\nmsg\nEOF\ngit push\n)\"",
      'git commit -F - <<EOF\n$(git push)\nEOF',
      'git commit -F notes.txt -- "docs/git push.md"',
      'git log -m --format=%B',
      'git push origin main',
      'echo "git push" | sh',
      'watch "git push"',
    ]) expect(asRun(line)).toBe(line);
  });
});

// The co-author rule reads what a commit writes (task rows 93 and 97): the messages taken out above, handed back.
describe('what a line keeps is handed back as its program receives it', () => {
  it('gives each message taken out, a body’s and a -c program’s too, and nothing where none is kept', () => {
    for (const [line, kept] of [
      ['git commit -qm \'feat: x\' -m "Signed-off-by: A <a@b>"', 'feat: x\nSigned-off-by: A <a@b>'],
      ["git commit -F - <<'EOF'\nfeat: x\n\nSigned-off-by: A <a@b>\nEOF", 'feat: x\n\nSigned-off-by: A <a@b>\n'],
      ["/bin/zsh -lc 'git add a && git commit -m \"Signed-off-by: A <a@b>\"'", 'Signed-off-by: A <a@b>'],
      ['git commit -m "$(git push)" && grep -r Signed-off-by .', ''],
    ] as const) expect([line, keptBy(line)]).toEqual([line, kept]);
    expect(keptBy("git commit -m \"$(cat <<'EOF'\nfeat: x\n\nSigned-off-by: A <a@b>\nEOF\n)\"")).toContain('\n\nSigned-off-by: A <a@b>\n');
  });
});

describe('each plain word is the word the shell hands its program', () => {
  it('hands on a quoted, escaped or split program and verb unquoted, at every depth', () => {
    cases([
      ['git commit -m "x" && "git" push', "git commit -m '' && git push"],
      ["'gh' \"pr\" create", 'gh pr create'],
      ["\\git g\"i\"t $'push'", 'git git push'],
      ['env "/usr/bin/git" push', 'env /usr/bin/git push'],
      ["/bin/zsh -lc '\"git\" push'", "/bin/zsh -lc 'git push'"],
      ["bash <<'EOF'\n'gh' pr create\nEOF", "bash <<'EOF'\ngh pr create\nEOF"],
    ]);
  });

  it('keeps a word whose quotes change what it is, a heredoc’s tag, and a body no shell runs', () => {
    for (const line of ['"FOO=bar" git status', 'ls "*.ts" "~/x" "$HOME"', "git push <<'EOF'\nEOF", "cat > notes.md <<'EOF'\n\"git\" push\nEOF"]) expect(asRun(line)).toBe(line);
  });
});
