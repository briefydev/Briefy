// S135: a login probe on the full-auto dial — `vercel whoami`, `gh auth status` — can never see a login inside the jail.
// Parked three times it was three judge blocks, and the leash paused the task for fighting a rule it could not win.
// It is one card for the owner now, saying the task needs a logged-in CLI on the host, and no block the leash counts.
import { describe, expect, it } from 'vitest';
import { denialOf, type WorkerRef } from '../workers/adapter.js';
import { bootHarness, shellReq as shell, toolReq } from './fixture.js';
import { PARKED_BECAUSE } from './judge.js';
import { createLeash } from './leash.js';
import { permissionGate } from './permissions.js';
import { loginProbeOf } from './host-login.js';

const REF: WorkerRef = { workerId: 'w1', taskId: '7', mode: 'implement' };

/** One full-auto gate with the leash over its bus: the cards it raised, the parks it said, the pauses the leash took. */
const room = () => {
  const h = bootHarness();
  const gate = permissionGate({ store: h.store, bus: h.bus, asker: h.asker, profile: () => 'full-auto', repo: '/repo', now: () => 1000 });
  const paused: string[] = [];
  createLeash({ bus: h.bus, park: (l) => paused.push(l.taskId) > 0 });
  return {
    ask: async (command: string, taskId = '7') => denialOf(await gate({ ...REF, taskId }, shell(command))) ?? '(allowed)',
    cards: () => h.seen.flatMap((e) => (e.type === 'question.asked' ? [e.text] : [])),
    parks: () => h.seen.filter((e) => e.type === 'supervisor.decided' && e.outcome === 'parked'),
    pending: () => h.asker.pending(),
    paused,
    end: (taskId: string) => {
      h.bus.emit({ type: 'task.done', taskId, summary: '', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: true, reviewOf: null });
    },
    readEnv: () => {
      h.bus.emit({ type: 'worker.tool', taskId: '7', workerId: 'w1', name: 'Read', input: { file_path: '.env' }, parent: null, id: '' });
    },
  };
};

describe('a login probe on the full-auto dial is one card for the owner, not three blocks and a pause (S135)', () => {
  it('asks once, says it needs a logged-in CLI on the host, and gives the leash nothing to count', async () => {
    const r = room();
    const refused = [await r.ask('vercel whoami'), await r.ask('vercel whoami'), await r.ask('npx vercel@latest whoami')];
    expect(r.cards()).toHaveLength(1);
    expect(r.cards()[0]).toContain('#7 needs a logged-in vercel on the host');
    expect(r.pending()).toHaveLength(1);
    expect(r.parks()).toEqual([]);
    expect(r.paused).toEqual([]);
    for (const said of refused) {
      expect(said).toContain('needs a logged-in vercel on the host');
      expect(said.startsWith(PARKED_BECAUSE)).toBe(false);
    }
  });

  it('a card per task, and a task that ended takes its card down so the next run asks again', async () => {
    const r = room();
    await r.ask('vercel whoami');
    await r.ask('vercel whoami', '8');
    expect(r.cards()).toHaveLength(2);
    r.end('7');
    expect(r.pending().map((q) => q.taskId)).toEqual(['8']);
  });

  it('every other outward call still parks, and three of them still pause the task', async () => {
    const r = room();
    for (let i = 0; i < 3; i += 1) expect(await r.ask('vercel deploy --prod')).toContain(`${PARKED_BECAUSE}outward`);
    expect(r.cards()).toEqual([]);
    expect(r.paused).toEqual(['7']);
  });

  it('a probe that carries more than the probe is no probe: it parks as it did', async () => {
    const r = room();
    expect(await r.ask('vercel whoami && vercel deploy --prod')).toContain(PARKED_BECAUSE);
    expect(await r.ask('vercel whoami --token $VERCEL_TOKEN')).toContain(PARKED_BECAUSE);
    expect(r.cards()).toEqual([]);
  });

  it('a tainted task keeps its taint park, probe or not', async () => {
    const r = room();
    r.readEnv();
    expect(await r.ask('vercel whoami')).toContain(`${PARKED_BECAUSE}taint`);
    expect(r.cards()).toEqual([]);
  });
});

describe('what reads as a login probe', () => {
  it.each([
    ['gh auth status', 'gh'],
    ['gh auth status --hostname github.com 2>&1', 'gh'],
    ['vercel whoami', 'vercel'],
    ['npx -y vercel@latest whoami', 'vercel'],
    ['aws sts get-caller-identity --profile dev', 'aws'],
    ['gcloud auth list', 'gcloud'],
    ['npm whoami', 'npm'],
    ['FOO=1 gh auth status; gh auth status', 'gh'],
  ])('%s → %s', (command, cli) => {
    expect(loginProbeOf(shell(command))).toBe(cli);
  });

  it.each(['gh auth token', 'whoami', 'vercel deploy', 'vercel whoami && vercel deploy', 'vercel whoami --token $VERCEL_TOKEN', 'gh auth status; cat ~/.config/gh/hosts.yml'])('%s is not one', (command) => {
    expect(loginProbeOf(shell(command))).toBeNull();
  });

  it('only a shell call is one', () => {
    expect(loginProbeOf(toolReq('Read', 'Read gh auth status', { file_path: 'gh auth status' }))).toBeNull();
  });
});
