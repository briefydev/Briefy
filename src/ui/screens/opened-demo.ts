// The three command surfaces with something in them (pass 4 §2), the way `gate.ts` keeps `GATE_DEMO` and
// `WHY_DEMO` beside the screens they are for. One set of rows, so the model tests and the key tests are looking
// at the same report rather than at two that drifted apart.
import type { ChecksView } from './checks-screen.js';
import type { MemoryView } from './memory-screen.js';
import type { Report } from './report.js';
import { KEY } from '../keys.js';

const LINE = 44;
const USED = 4;
const ADDED = 24;
const REMOVED = 3;
const TESTED = 41;

export const REPORT_DEMO: Report = {
  id: '7',
  summary: 'Retry an upload three times, then give up',
  branch: 'briefy/task-7',
  worktree: '/tmp/wt/task-7',
  tests: 'tested first by codex:m-test, failing before the build · 1 test file the tester committed before the build, none edited: src/upload.test.ts',
  changes: [
    { path: 'src/upload.ts', kind: 'modified', note: 'three tries, then it gives up', added: ADDED, removed: REMOVED },
    { path: 'src/upload.test.ts', kind: 'added', note: '', added: TESTED, removed: 0 },
  ],
  doneWhen: [
    { criterion: 'tests pass', met: true, command: 'npm test', evidence: 'ℹ tests 318\nℹ pass 318\nℹ fail 0' },
    { criterion: 'no new dependency', met: false, command: 'git diff main -- package.json', evidence: '' },
  ],
  decisions: ['Backoff is fixed, not exponential: the endpoint is ours and it is not rate limited.'],
  lessons: ['The upload route had no test at all before this.'],
  openQuestions: ['Should a cancelled upload be retried at all?'],
  risks: ['The abort signal is not passed through to the retry'],
  findings: [{ path: 'src/upload.ts', line: LINE, severity: 'blocker', claim: 'the retry swallows the abort signal' }],
  cost: { total: '$1.03', split: 'tester $0.78 · builder $0.24', reviews: ['reviewed by #9 $0.94'], usage: [], short: '' },
  keys: [{ key: KEY.diff, label: 'its diff', strong: true }, { key: 'esc', label: 'back' }],
};

export const MEMORY_DEMO: MemoryView = {
  kind: '',
  kept: [
    { id: 3, kind: 'rule', text: 'never use --no-verify', source: 'turn:t1 (user)', note: 'kept' },
    { id: 4, kind: 'project', text: 'the uploader is in src/upload.ts', source: 'scan (scan)', note: 'expires in 30d' },
  ],
  grants: [{ id: 9, tool: 'Bash', target: 'npm test', state: 'until 2026-10-11', used: USED }],
  at: 0,
  keys: [{ key: KEY.forget, label: 'forget · revoke' }, { key: KEY.why, label: 'why' }, { key: 'esc', label: 'back' }],
};

export const CHECKS_DEMO: ChecksView = {
  path: '/repo/.briefy.json',
  source: 'declared',
  note: '.briefy.json: test',
  declared: [{ name: 'test', run: 'npm test' }],
  detected: [{ name: 'test', run: 'npm test' }, { name: 'lint', run: 'npm run lint' }],
  policy: 'balanced',
  keys: [{ key: KEY.write, label: 'declare what was detected', strong: true }, { key: 'esc', label: 'back' }],
};
