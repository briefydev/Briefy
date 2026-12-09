// E160's 15 installed-CLI executions stay available on demand; unit host cases share the exact probes.
import { privateHome } from '../../workers/fixture.js';
import { caseGroup, OK_COLUMN, runEval, type Checks } from '../kit.js';
import { CASES } from './contracts.js';

// Version asks can write caches too: no CLI runs in the developer's own home.
Object.assign(process.env, await privateHome());

await runEval<Checks>({
  id: 'e160',
  casesPath: 'src/evals/sets/e160.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: "gate: each room-only CLI installed here is a version a room opens on, and its own help or its own code names every flag its room passes · gemini lists the room's extension, enabled · opencode and kilo load the room's plugin and not the repo's · no model is called, no login is needed",
  run: async () => [await caseGroup('e160', 'room-only', CASES)],
});
