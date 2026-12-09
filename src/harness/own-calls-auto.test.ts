// A machine whose only login is its coding CLI's plan has no login for Briefy's own calls (`providers/own-route.ts`),
// so a folder that never said runs them in its workers — kept in the config, said once, never against a word given.
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, ownCallsInWorkers, type Config } from '../core/config.js';
import { NOTHING_SIGNED_IN, type AuthStatus } from '../providers/auth.js';
import { saidOwnCalls, settleOwnCalls } from './own-calls-auto.js';

const FOLDER = '/work/app';
const PLAN_ONLY: AuthStatus = { ...NOTHING_SIGNED_IN, sessionLogin: true };

/** A config a save is folded into, as the daemon's own keeper folds one. */
const kept = (start: Config = DEFAULT_CONFIG) => {
  let config = start;
  const saves: Pick<Config, 'ownCalls'>[] = [];
  return { config: () => config, saves, save: (patch: Pick<Config, 'ownCalls'>) => { saves.push(patch); config = { ...config, ...patch }; return Promise.resolve(); } };
};
const settled = (auth: AuthStatus, k = kept(), folder = FOLDER): Promise<boolean> => settleOwnCalls({ config: k.config, save: k.save, folder, auth, cwd: FOLDER });

describe('own calls where no login may carry them', () => {
  it('run in the workers of a folder that never said, on a machine with the plan login alone — kept in the config', async () => {
    const k = kept();
    // On by default (decision 1, 2026-11-16) — and kept as a word here, so the folder does not follow the default if it moves.
    const before = ownCallsInWorkers(k.config(), FOLDER);
    expect(await settled(PLAN_ONLY, k)).toBe(true);
    expect(k.saves).toEqual([{ ownCalls: { [FOLDER]: 'on' } }]);
    expect([before, ownCallsInWorkers(k.config(), FOLDER)]).toEqual([true, true]);
    // Settled once: the next start reads the word that was kept and writes nothing.
    expect(await settled(PLAN_ONLY, k)).toBe(false);
    expect(k.saves).toHaveLength(1);
  });

  it('leave a folder that said off, a machine with a route, a scripted boot, a login-less one and a bare folder as they are', async () => {
    const off = kept({ ...DEFAULT_CONFIG, ownCalls: { [FOLDER]: 'off' } });
    expect(await settled(PLAN_ONLY, off)).toBe(false);
    for (const auth of [{ ...PLAN_ONLY, responsesKey: 'sk-test' }, { ...PLAN_ONLY, codexLogin: true }, { ...PLAN_ONLY, scripted: true as const }, NOTHING_SIGNED_IN]) {
      const k = kept();
      expect(await settled(auth, k)).toBe(false);
      expect(k.saves).toEqual([]);
    }
    const bare = kept();
    expect(await settled(PLAN_ONLY, bare, '')).toBe(false);
    expect(off.saves).toEqual([]);
    expect(bare.saves).toEqual([]);
  });

  // A boot that says its own word (`BootOptions.ownCalls`): kept before anything reads the switch, over the default and
  // the plan-login switch, and told to nobody (2026-11-17).
  it('keep the word a boot says for its folder, and tell nobody', async () => {
    const k = kept();
    expect(await settleOwnCalls({ config: k.config, save: k.save, folder: FOLDER, auth: PLAN_ONLY, cwd: FOLDER, said: 'off' })).toBe(false);
    expect(k.saves).toEqual([{ ownCalls: { [FOLDER]: 'off' } }]);
    expect(ownCallsInWorkers(k.config(), FOLDER)).toBe(false);
  });

  // The line named `/own-calls off` as the way back until 2026-11-28: on this machine that leaves the chat with no
  // model, so it says where the steps run and names no way out (`providers/own-route.ts OWN_CALLS_MOVED`).
  it('are said once on the front’s news line, naming no way out, and not at all where nothing was switched', async () => {
    const said: string[] = [];
    const front = { wake: (line: string) => { said.push(line); return Promise.resolve(); } };
    await saidOwnCalls({ switched: false, front });
    expect(said).toEqual([]);
    await saidOwnCalls({ switched: true, front });
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('run in your agents');
    expect(said[0]).not.toContain('/own-calls');
  });
});
