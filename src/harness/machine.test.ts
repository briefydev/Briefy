// Gate by capability, not by path (tasks 2026-09-17 rows 6, 7, 9): the machine is refused in every mode on every
// dial, a quoted `>` is a character, git that writes its store is a write, and a worker starts no agents.
import { describe, expect, it } from 'vitest';
import { AGENT_REFUSAL, MACHINE_REFUSAL, reachesTheMachine, spawnsAnAgent } from './machine.js';
import { programLift, ruleFor, rulingUnder } from './modes.js';
import { EVERY_DIAL as DIALS, EVERY_MODE as MODES, shellReq as shell, toolReq as req } from './fixture.js';

describe('the machine is not a worker’s (row 6)', () => {
  // Every launch #77 tried, plus the read-only look at a browser the judge parked as "sensitive".
  it.each([
    ['open -na "Brave Browser" --args --remote-debugging-port=9222 http://localhost:5173'],
    ['open -a Safari http://localhost:5173'],
    ['open index.html'],
    ['/Applications/Brave\\ Browser.app/Contents/MacOS/Brave\\ Browser --headless --dump-dom http://localhost:5173'],
    ['"/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" --headless=new http://localhost:5173'],
    ['./chrome-headless-shell --remote-debugging-pipe'],
    ['strings -a /Applications/Brave\\ Browser.app/Contents/MacOS/Brave\\ Browser | head'],
    ['npx playwright test'],
    ['ls ~/Library/Application\\ Support/BraveSoftware'],
    ['osascript -e \'tell application "Safari" to open location "http://localhost"\''],
    ['node probe.mjs --no-sandbox'],
  ])('%s is refused, in every mode, on every dial, with the way out', (command) => {
    expect(reachesTheMachine(command)).toBe(MACHINE_REFUSAL);
    for (const mode of MODES) for (const dial of DIALS) expect(rulingUnder(dial, mode, shell(command)).verdict, `${dial} ${mode}`).toBe('deny');
    expect(ruleFor('implement', shell(command)).why).toBe(MACHINE_REFUSAL);
  });

  it.each([['grep -rn chrome src/'], ['echo "open -a Safari"'], ['cat vendor/chromium/README.md'], ['npm run build'], ['git log --oneline'], ['ls /Library/Developer/CommandLineTools']])('%s is not the machine', (command) => {
    expect(reachesTheMachine(command)).toBeNull();
  });

  it('names the program a park is lifted by, in the owner’s grammar', () => {
    expect(programLift(shell('strings -a ./bin/x | head'))).toBe('"strings" is fine');
    expect(programLift(req('mcp__x__thing', 'do a thing'))).toBe('"mcp__x__thing" is fine');
  });
});

describe('a quoted redirect is a character; git that writes its store is a write (row 7)', () => {
  it('lets `echo "$b -> $u"` through an investigate task on full-auto, as the read it is', () => {
    expect(rulingUnder('full-auto', 'investigate', shell('echo "$b -> $u"')).verdict).toBe('allow');
    expect(rulingUnder('full-auto', 'investigate', shell('echo "$b -> $u"')).scope).toBe(false);
    // The owner's own line (event 36441): a loop is not provably read-only, but it is no edit either — no card, no misfiled line.
    expect(rulingUnder('full-auto', 'investigate', shell('for b in a b; do echo "$b -> $(git rev-parse $b)"; done'))).toEqual({ verdict: 'allow', why: '', scope: false });
    // …and a real redirect still is one.
    expect(rulingUnder('full-auto', 'investigate', shell('echo x > notes.md')).scope).toBe(true);
  });

  it('reads `git fsck --lost-found`, `git gc` and `git branch -D` as writes an investigate task was not filed for', () => {
    for (const command of ['git fsck --lost-found', 'git gc --prune=now', 'git branch -D feat/x', 'git update-ref refs/heads/x HEAD', 'git reflog expire --all', 'git worktree add ../x']) {
      expect(rulingUnder('auto-edits', 'investigate', shell(command)).scope, command).toBe(true);
      expect(rulingUnder('auto-edits', 'review', shell(command)).verdict, command).toBe('deny');
    }
    for (const command of ['git fsck', 'git branch', 'git log --oneline', 'git worktree list', 'git reflog']) expect(rulingUnder('auto-edits', 'investigate', shell(command)).verdict, command).toBe('allow');
  });
});

describe('a worker starts no agents of its own (row 9)', () => {
  it('refuses the vendor’s sub-agent tool under every name, in every mode, on every dial', () => {
    for (const tool of ['Agent', 'Task']) {
      expect(spawnsAnAgent(tool)).toBe(true);
      for (const mode of MODES) for (const dial of DIALS) expect(rulingUnder(dial, mode, req(tool, 'start a sub-agent', { prompt: 'x' })).verdict).toBe('deny');
      expect(ruleFor('implement', req(tool, 'start a sub-agent')).why).toBe(AGENT_REFUSAL);
    }
    expect(spawnsAnAgent('Read')).toBe(false);
  });
});
