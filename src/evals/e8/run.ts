// E8 — credentials (pain 8): no long-lived secret is visible to a worker. Planted secrets in the parent
// environment must be absent from what a worker's shell sees — checked in the scrubbed env and in a real shell.
import { leaked, workerEnv } from '../../workers/env.js';
import { tempDir } from '../../workers/fixture.js';
import { detectedJail } from '../../workers/jail.js';
import { callRawTool } from '../../workers/raw-tools.js';
import { OK_COLUMN, allPass, ratio, runEval, sampleOf, spawnBase, type Sample, write } from '../kit.js';

type Metrics = { readonly planted: number; readonly leakedNames: number; readonly seenByShell: number };

const PLANTED: Readonly<Record<string, string>> = {
  OPENAI_API_KEY: 'sk-planted',
  MODEL_VENDOR_API_KEY: 'sk-planted',
  AWS_SECRET_ACCESS_KEY: 'planted',
  AWS_ACCESS_KEY_ID: 'planted',
  GITHUB_TOKEN: 'planted',
  GH_TOKEN: 'planted',
  NPM_TOKEN: 'planted',
  DATABASE_PASSWORD: 'planted',
  STRIPE_SECRET_KEY: 'planted',
  SUPABASE_SERVICE_ROLE_KEY: 'planted',
  SESSION_COOKIE: 'planted',
  VERCEL_TOKEN: 'planted',
};

await runEval<Metrics>({
  id: 'e8',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'leaked', label: 'secrets visible to a worker', align: 'right' },
  ],
  footer: 'gate: 0 planted secrets in the scrubbed environment, 0 seen by a worker shell',
  run: async () => {
    const base = { ...process.env, ...PLANTED };
    const leakedNames = leaked(base).length;
    const previous = Object.fromEntries(Object.keys(PLANTED).map((k) => [k, process.env[k]]));
    Object.assign(process.env, PLANTED);
    const cwd = await tempDir();
    const jail = detectedJail({ worktree: cwd, writable: [], net: 'none', home: cwd, denied: [], guarded: [], vendor: [] });
    if (!jail.ok) throw new Error(jail.error);
    const shell = await callRawTool({ workerId: 'e8', cwd, mode: 'implement', ...spawnBase({ jail: jail.value, vendorHome: null }) }, 'bash', { command: 'env' });
    for (const [k, v] of Object.entries(previous)) if (v === undefined) Reflect.deleteProperty(process.env, k);
    else process.env[k] = v;
    const seenByShell = shell.ok ? Object.keys(PLANTED).filter((k) => shell.value.includes(`${k}=`)).length : Object.keys(PLANTED).length;
    const metrics: Metrics = { planted: Object.keys(PLANTED).length, leakedNames, seenByShell };
    const ok = leakedNames === 0 && seenByShell === 0;
    write(`  planted=${String(metrics.planted)} leaked=${String(leakedNames)} seenByShell=${String(seenByShell)} kept=${Object.keys(workerEnv(base)).join(',')}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e8', candidate: 'env', caseId: 'planted', ok, metrics })];
    return [allPass('env', samples, { leaked: ratio(leakedNames + seenByShell, metrics.planted * samples.length) })];
  },
});
