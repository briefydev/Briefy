// E156's installed-Codex executions stay available on demand; unit host cases share the exact probes.
import { caseGroup, OK_COLUMN, runEval, type Checks } from '../kit.js';
import { CASES } from './contracts.js';

await runEval<Checks>({
  id: 'e156',
  casesPath: 'src/evals/sets/e156.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: "gate: the installed codex trusts a room's hooks by the hashes Briefy records, with no bypass flag, and reads them untrusted without · the repo's own .codex hooks are never listed · no model is called",
  run: async () => [await caseGroup('e156', 'codex-room', CASES)],
});
