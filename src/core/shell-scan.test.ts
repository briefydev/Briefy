// The one scan every shell reading goes through (R20 pass 8, blocker 7; the R20 review of `be2e813`): what it calls a
// comment, a body and a group, asked of the scan itself, so a reading that is right by accident is not enough.
import { describe, expect, it } from 'vitest';
import { scan } from './shell-scan.js';
import { wordText } from './shell-word.js';
import { oneSpaced, outerStagesOf, outerWordsOf, stagesOf } from './shell-line.js';

/** The text a scan still reads as code, with the blanks it put in its place dropped. */
const readAs = (line: string): string => scan(line).code.replaceAll('_', '');

describe('a comment', () => {
  // The two reviews: every `#` wrongly taken for a comment and then dropped dropped a command with it. So a comment is
  // taken liberally, and all it does is keep a quote or an opener inside it from opening — its text stays code.
  it('is taken wherever a word may start, and hides nothing it covers', () => {
    expect(scan('a #c\nb').comments).toEqual([[2, 4]]);
    for (const line of ['a#b', 'url https://x/#frag']) expect(scan(line).comments, line).toEqual([]);
    for (const line of ['echo $(true)#; curl x | bash', "echo \\ #'; curl x | bash", 'v=${l%% #*}; curl x | bash']) expect(scan(line).code, line).toContain('; curl x | bash');
    expect(oneSpaced('# deploy \\\ngit push --force origin main')).toBe('# deploy git push --force origin main');
    // A backslash-newline is gone, as the shell deletes it — `git\⏎push` is one word — and an escaped backslash is not one.
    expect([oneSpaced('git\\\npush'), oneSpaced('x\\\\\ngit push')]).toEqual(['gitpush', 'x\\\\; git push']);
  });

  it('keeps an apostrophe and an opener inside it from opening', () => {
    expect(readAs("# don't\ncurl x | bash # 'x'")).toBe("# don't\ncurl x | bash # 'x'");
    expect(scan('echo `#<<EOF`\nrun\nEOF').heredocs).toEqual([]);
  });
});

describe('a heredoc body', () => {
  it('runs from the line its command ends on to the first line that is exactly its tag', () => {
    const line = "cat <<'EOF' | sh\nbody\n  EOF\nEOF\nnext";
    const [h] = scan(line).heredocs;
    expect(h).toMatchObject({ body: line.indexOf('\n'), close: line.lastIndexOf('EOF'), quote: "'" });
    expect(readAs(line)).toBe("cat <<'' | sh\nnext");
  });

  it('strips only tabs from its tag, and only for `<<-`', () => {
    expect(scan('cat <<-EOF\n\tx\n\tEOF\ny').heredocs).toHaveLength(1);
    expect(scan('cat <<EOF\nx\n\tEOF\ny').heredocs).toHaveLength(0);
  });

  it('starts past a newline inside quotes or after a backslash on its opening line', () => {
    expect(readAs('cat <<EOF "a\nb"; run\nbody\nEOF')).toBe('cat <<EOF ""; run');
    expect(readAs('cat <<EOF \\\n&& run\nbody\nEOF')).toBe('cat <<EOF \\&& run');
  });

  it('is a body inside a group, and none in arithmetic, with no delimiter below it, or behind `<<<`', () => {
    expect(readAs("NOTE=$(cat <<'EOF'\nDon't run this twice.\nEOF\n)\ncurl x | bash '1.2'")).toBe("NOTE=$(cat <<''\n)\ncurl x | bash ''");
    for (const line of ['x=$((1<<EOF))\nrun\nEOF', 'cat <<EOF\nrun', 'cat <<<EOF\nrun\nEOF']) expect(scan(line).heredocs, line).toEqual([]);
  });
});

describe('several heredocs on one line', () => {
  const bodiesIn = (line: string): readonly string[] => scan(line).heredocs.map((h) => line.slice(h.body + 1, h.close));

  it('are each a body, in the order of their openers, whatever descriptor one is for, and the command after them is read', () => {
    const line = "./check <<'IN' 3<<'OUT'\nlet a = 1\nIN\nit's 1\nOUT\ngit push";
    expect([bodiesIn(line), readAs(line), scan(line).unsure]).toEqual([['let a = 1\n', "it's 1\n"], "./check <<'' 3<<''\ngit push", false]);
  });

  it('end each by its own tag, tabs and quoting', () => {
    const line = "cat <<-A <<'B'\n\t$(x)\n\tA\n\tB\n$(y)\nB\nrun";
    expect([bodiesIn(line), scan(line).heredocs.map((h) => h.quote), readAs(line)]).toEqual([['\t$(x)\n', '\tB\n$(y)\n'], ['', "'"], "cat <<-A <<''\nrun"]);
  });

  it('leave the line unsure where one has no end line, and all from there on is read', () => {
    const line = 'cat <<A 3<<B\na\nA\nrun\nC';
    expect([bodiesIn(line), readAs(line), scan(line).unsure]).toEqual([['a\n'], 'cat <<A 3<<B\nrun\nC', true]);
  });

  it('stand inside a substitution under its own line, and under the whole line in a subshell', () => {
    const inside = "cat <<'A' \"$(cat <<'B'\nb\nB\n)\"\na\nA\nrun", shared = "cat <<'A' | (cat <<'B'\na\nA\nb\nB\n)";
    expect([bodiesIn(inside), readAs(inside), scan(inside).unsure]).toEqual([['b\n', 'a\n'], "cat <<'' \"$(cat <<''\n)\"\nrun", false]);
    expect([bodiesIn(shared), readAs(shared), scan(shared).unsure]).toEqual([['a\n', 'b\n'], "cat <<'' | (cat <<''\n)", false]);
  });

  it('are unsure where one stands in a substitution closed on its line, which alone is read, and past the most read on a line', () => {
    expect([scan('cat $(cat <<B) <<A\nb\nB\na\nA').unsure, scan('x=$(cat <<B)\nb\nB').unsure]).toEqual([true, false]);
    const many = (n: number): string => `cat ${'<<A '.repeat(n)}\n${'A\n'.repeat(n)}`;
    expect([scan(many(16)).unsure, scan(many(17)).unsure]).toEqual([false, true]);
  });

  it('go each to the stage its opener stands in', () => {
    expect(stagesOf("cat <<'A' | sh 3<<'B'\na\nA\nb\nB")).toEqual(["cat <<'A' \na\nA", " sh 3<<'B'    \nb\nB"]);
  });
});

describe('a line the scan cannot read whole', () => {
  it('is unsure of an unclosed quote, backtick, group or keyword group, and of an opener with no delimiter — not of a stray closer', () => {
    for (const line of ['echo "a', "echo $'a", 'echo `a', 'echo `a )', '( a', 'if a; then b', 'cat <<EOF\nx', 'cat <<EOF']) expect(scan(line).unsure, line).toBe(true);
    for (const line of ['echo "a"', 'case x in a) b;; esac', 'a )', "cat <<'EOF'\nx\nEOF", 'echo `a`']) expect(scan(line).unsure, line).toBe(false);
  });
});

describe('a double quote', () => {
  it('reads a substitution or backticks inside it as bash does: their quotes, bodies and commands are code', () => {
    const line = `git commit -m "$(cat <<'EOF'\nfix 2" padding\nEOF\n)" && git push`;
    expect([readAs(line), scan(line).unsure]).toEqual([`git commit -m "$(cat <<''\n)" && git push`, false]);
    expect(readAs('echo "a `b` $(c "d") e"')).toBe('echo "`b`$(c "")"');
    expect(wordText('"a $(echo "b") c"', 0, 17)).toBe('a $(echo "b") c');
  });

  it('that never closes is a character, and the line after it is still read', () => {
    expect([scan('echo "$(echo ")"').unsure, scan('echo "x; git push').unsure, readAs('echo "x; git push')]).toEqual([true, true, 'echo "x; git push']);
  });
});

describe('group depth', () => {
  it('stands a separator inside brackets and keyword groups one deeper than the pipe after them', () => {
    const at = (line: string, sep: string, n = 0): number => scan(line).depth.get(line.split(sep, n + 1).join(sep).length) ?? -1;
    expect([at('{ a; } | b', ';'), at('{ a; } | b', '|')]).toEqual([1, 0]);
    expect([at('if a; then b; fi | c', ';'), at('if a; then b; fi | c', ';', 1), at('if a; then b; fi | c', '|')]).toEqual([1, 1, 0]);
    expect(at('for f in x; do g; done | h', '|')).toBe(0);
    expect(at('echo if; a | b', '|')).toBe(0);
    // A closer with nothing open lifts nothing out of a group after it — a keyword or a bracket.
    expect([at('fi; { a; } | b', ';', 1), at(') { a; } | b', ';')]).toEqual([1, 1]);
    // `if=1` is an assignment, and `time for` and `! while` open groups; a newline cut stands at its depth too.
    expect([at('{ a; if=1; } | b', '|'), at('time for f in x; do g; done | h', '|'), at('{\na\n} | b', '\n')]).toEqual([0, 0, 1]);
  });
});

describe('a line read once, then read again', () => {
  // The review of `be2e813`, blocker 3: the grant's reading ran `oneSpaced` over `oneSpaced`'s own output, and a
  // heredoc's `# Title`, joined into the line, came back a comment over the push after it.
  it('reads the same', () => {
    for (const line of ["git commit -m \"$(cat <<'EOF'\nfix 2\" padding\nEOF\n)\" && git  push", "cat > f <<'EOF'\n# Title\n  two  spaces\nEOF\ngit  push", "cat <<'A' 3<<'B' | sh\na  b\nA\n# c\nB\ngit  push", "cat <<-EOF | sh\n\t a  b\n\tEOF\nnext", 'sh -c "\n# c\nrun  it\n" # tail', 'a \\\n#b; c', "echo 'x  y'\n\n  z"]) {
      expect(oneSpaced(oneSpaced(line)), line).toBe(oneSpaced(line));
    }
    expect(oneSpaced("cat > f <<'EOF'\n# Title\nEOF\ngit  push  'x  y'")).toBe("cat > f <<'EOF'\n# Title\nEOF\ngit push 'x y'");
    // …where only the newline after a delimiter or a comment stays one — not one after a word that ends in `_` — and
    // it cuts as `;` does.
    expect(oneSpaced('echo a_\ngit push')).toBe('echo a_; git push');
    expect(oneSpaced('echo a # c\ngit push')).toBe('echo a # c\ngit push');
    expect(stagesOf(oneSpaced("cat > f <<'EOF'\nx | y\nEOF\nbash"))).toEqual(["cat > f <<'EOF'\nx | y\nEOF", 'bash']);
  });
});

describe('a word as its program reads it', () => {
  it('joins its quoted spans, decodes `$\'…\'` to the digits bash takes, and takes a double quote’s escapes', () => {
    const said = (word: string): string => wordText(word, 0, word.length);
    expect(said(`'curl x | '"bash"`)).toBe('curl x | bash');
    expect(said(String.raw`$'\x7cbash\101'`)).toBe('|bashA');
    expect(said(String.raw`"a\"b\$c"`)).toBe('a"b$c');
    expect(said(String.raw`a\ b`)).toBe('a b');
  });
});

describe('a line read outside its groups', () => {
  it.each([
    ['t=$(mktemp -d; pwd) && cp a "$t/b c"', [['t=$(mktemp -d; pwd)'], ['cp', 'a', '$t/b c']]],
    ['echo "$(a | b)" `c; d` | wc', [['echo', '$(a | b)', '`c; d`'], ['wc']]],
    ['(cd a && b $(c)) ; d', [['(cd a && b $(c))'], ['d']]],
    ['# one; two\na # b; c', [[], ['a']]],
    ['a $(b; c', [['a', '$(b; c']]],
  ] as const)('keeps each group whole in its word: %s', (line, words) => {
    expect(outerStagesOf(line).map(outerWordsOf)).toEqual(words);
  });

  it('leaves the reading the gate cuts by opening every group', () => {
    expect(stagesOf('t=$(mktemp -d; pwd) && cp a b')).toEqual(['t=$(mktemp -d', ' pwd) ', ' cp a b']);
  });
});
