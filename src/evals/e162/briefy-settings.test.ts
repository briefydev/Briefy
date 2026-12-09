// The bench asks its home's sign-ins again as the app does (2026-11-16). It loaded the home's file and never asked:
// two runs stopped on a pin "is not installed any more" — the file carried no list of that sign-in — and the home was
// then written by hand. The sign-in here is a stand-in that counts its asks; the role table that judges the pin is real.
import { afterEach, expect, it, vi } from 'vitest';
import { createBus } from '../../core/events.js';
import { paths } from '../../core/paths.js';
import { ok } from '../../core/result.js';
import { roleSaid } from '../../harness/choices.js';
import { catalogPath } from '../../harness/discovery.js';
import { roleRows } from '../../harness/roles.js';
import { NOTHING_SIGNED_IN } from '../../providers/auth.js';
import { discovered, EMPTY_CATALOG, keepCatalog, setCatalog } from '../../providers/catalog.js';
import * as discover from '../../providers/discover.js';
import { tempDir } from '../../workers/fixture.js';
import { prepareBriefy } from './briefy-settings.js';

const FAMILY = 'codex-thread';
const original = paths.home;

afterEach(() => {
  vi.restoreAllMocks();
  setCatalog(EMPTY_CATALOG);
  Object.assign(paths, { home: original });
});

/** A bench home whose file was asked just now and kept this list. */
const homeWith = async (models: readonly string[]): Promise<void> => {
  const home = await tempDir();
  Object.assign(paths, { home });
  await keepCatalog(catalogPath(home), { at: new Date().toISOString(), families: { [FAMILY]: models } });
};

/** The sign-in as it answers today; the spy counts how often it is asked. */
const signIn = (models: readonly string[]) => {
  const landed: discover.Landed = { catalog: { at: new Date().toISOString(), families: { [FAMILY]: models } }, failed: [], answered: [FAMILY] };
  return vi.spyOn(discover, 'discoverAll').mockResolvedValue(landed);
};

/** A Briefy whose one worker family lists what the catalog says now; `/role` is answered off the real role table. */
const bench = (): Parameters<typeof prepareBriefy>[0] => {
  let chosen = '';
  const roles = (): ReturnType<typeof roleRows> => roleRows({ chosen: { worker: chosen }, taskPin: '', repoPin: '', measured: [], adapters: [{ id: 'codex', models: discovered(FAMILY) }], fronts: [], front: '' });
  const unset = (): Promise<never> => Promise.reject(new Error('no knob is set in these runs'));
  return {
    auth: { ...NOTHING_SIGNED_IN, codexLogin: true },
    bus: createBus(),
    tasks: { roles, reviewMode: () => 'on', ownCalls: () => false, setOwnCalls: unset, testsMode: () => 'on', setTestsMode: unset, effort: () => 'medium', setEffort: unset },
    front: {
      candidate: '',
      settings: {
        line: (said) => {
          chosen = said.split(' ')[2] ?? '';
          return Promise.resolve(ok(roleSaid(roles().find((row) => row.role === 'worker'), 'worker', chosen)));
        },
      },
    },
  };
};

it('asks the sign-ins once where the home’s list lacks a pinned model, and the pin then holds', async () => {
  await homeWith(['gpt-5.6-luna']);
  const asked = signIn(['gpt-6-astra', 'gpt-5.6-luna']);
  const b = bench();
  const pinned = await prepareBriefy(b, { BENCH_ROLES: 'worker=codex:gpt-6-astra' });
  expect(pinned.line).toContain('worker=codex:gpt-6-astra (chosen for this role)');
  // The answer is kept in the home's file: the run's next sample finds the pin there and asks nothing.
  await prepareBriefy(b, { BENCH_ROLES: 'worker=codex:gpt-6-astra' });
  expect(asked).toHaveBeenCalledTimes(1);
});

it('refuses a pin only on what the sign-in says today', async () => {
  await homeWith(['gpt-5.6-luna']);
  const asked = signIn(['gpt-5.6-luna']);
  await expect(prepareBriefy(bench(), { BENCH_ROLES: 'worker=codex:gpt-9-nova' })).rejects.toThrow('codex:gpt-9-nova is not installed any more');
  expect(asked).toHaveBeenCalledTimes(1);
});

it('asks nothing where the home’s list is an hour young and carries the pin', async () => {
  await homeWith(['gpt-5.6-luna']);
  const asked = signIn([]);
  await prepareBriefy(bench(), { BENCH_ROLES: 'worker=codex:gpt-5.6-luna' });
  expect(asked).not.toHaveBeenCalled();
});
