// What is read before a native Codex worker starts open, by repository.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { causeIn } from '../core/fault.js';
import { err, ok } from '../core/result.js';
import { briefyCodexProfile } from '../providers/login-homes.js';
import { nativeSession } from '../providers/native-session.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { tempDir, writeTree } from './fixture.js';
import { openUnder } from './native-open.js';
import { scriptedNativeServer, underSettings } from './native-fixture.js';
import { ownStarts } from './own-starts-fixture.js';

vi.mock('../providers/native-session.js', () => ({ nativeSession: vi.fn() }));
vi.mock('../providers/login-homes.js', async (real) => ({ ...await real<typeof import('../providers/login-homes.js')>(), briefyCodexProfile: vi.fn() }));
/** The Codex of a computer that sets this above every thread. */
const onComputer = (config: Readonly<Record<string, unknown>>, allowed?: readonly string[]): void => {
  const layers = [{ name: { type: 'legacyManagedConfigTomlFromFile', file: '/etc/codex/managed_config.toml' }, config }];
  const call = underSettings(() => Promise.resolve(err('not asked for')), { 'config/read': { config, layers }, 'configRequirements/read': { requirements: allowed === undefined ? null : { allowedApprovalPolicies: allowed } } });
  vi.mocked(nativeSession).mockResolvedValue(ok({ server: scriptedNativeServer({ call }), bin: '/pinned/codex', profile: '/private/profile' }));
};
/** The module as a Briefy that has just started has it. */
const started = async (): Promise<typeof import('./native-open.js')> => { vi.resetModules(); return import('./native-open.js'); };
/** Why a start in `/repo` would not be open, by what is read for it. */
const readOnce = async (): Promise<string | null | undefined> => (await started()).nativeUnasked.read?.('/repo');

beforeEach(() => { vi.mocked(nativeSession).mockReset(); });

describe('whether a native worker may start open', () => {
  it.each([
    { set: 'nothing', config: {}, why: null },
    { set: 'when Codex asks', config: { approval_policy: 'never' }, allowed: ['never'], why: 'managed_config.toml sets when Codex asks' },
    { set: 'which variables a command keeps', config: { shell_environment_policy: { include_only: ['PATH'] } }, why: 'managed_config.toml keeps from a command the variables' },
  ])('reads a computer that sets $set', async ({ config, allowed, why }) => {
    onComputer(config, allowed);
    expect(await readOnce()).toEqual(why === null ? null : expect.stringContaining(why));
  });

  it('reads Codex’s own sandbox in Briefy’s profile for it', async () => {
    const { nativeSandbox } = await started(), profile = await tempDir();
    vi.mocked(briefyCodexProfile).mockResolvedValue(ok(profile));
    expect(await nativeSandbox('/repo')).toBeUndefined();
    await writeTree(profile, { 'config.toml': 'default_permissions = "mine"\n' });
    expect(await nativeSandbox('/repo')).toBe(`with a permission profile set in ${profile}/config.toml`);
  });

  it('leaves a session that does not start to say so itself', async () => {
    vi.mocked(nativeSession).mockResolvedValue(err('signed out'));
    expect(await readOnce()).toBeNull();
  });

  it.each([{ approvalPolicy: 'never' }, { approvalPolicy: 'untrusted', approvalsReviewer: 'auto_review' }])('ends the start of a thread that answers %j, and keeps the next in the sandbox', async (answer) => {
    const { nativeUnasked, openAnswered } = await started();
    expect([openAnswered({}), openAnswered({ approvalPolicy: 'untrusted', approvalsReviewer: 'user' }), nativeUnasked.why('/repo')]).toEqual([null, null, null]);
    expect(openAnswered(answer)?.ok).toBe(false);
    expect(nativeUnasked.why('/repo')).toContain('does not ask about every call');
  });

  const RULES = { layers: [], above: [], config: {}, required: { allowedApprovalPolicies: ['never'] }, requiredIn: '/etc/codex/requirements.toml' };
  it('keeps what a start found in its checkout to that repository', async () => {
    const { nativeUnasked, openUnder } = await started();
    const why: unknown = expect.stringContaining('does not ask about every call');
    expect(causeIn(await openUnder(RULES, '/repo') ?? ok(null))).toEqual({ kind: 'sandbox', why });
    expect(['/repo', '/other'].map(nativeUnasked.why)).toEqual([why, null]);
  });

  it('keeps nothing for the next start where a start’s requirements could not be read', async () => {
    const { nativeUnasked, openUnder } = await started();
    expect((await openUnder({ ...RULES, required: null }, '/repo'))?.ok).toBe(false);
    expect(nativeUnasked.why('/repo')).toBeNull();
  });
});

describe('native workers of one repository that start at once', () => {
  const READ = { layers: [], above: [], config: {}, required: {}, requiredIn: '/etc/codex/requirements.toml' }, OPEN = { ran: ['open'], kept: [] };
  /** Each task's start finds its requirements, but those of the tasks `unread`. */
  const startsBut = (...unread: readonly string[]): ReturnType<typeof ownStarts> =>
    ownStarts('/repo', codexNativeAdapterFor(null), async (taskId) => await openUnder({ ...READ, required: unread.includes(taskId) ? null : {} }, '/repo') ?? ok(null));

  it('are each in the sandbox once their own start could not read enough, and open where theirs could', async () => {
    onComputer({});
    const starts = startsBut('a', 'b'), again = { ran: ['open', 'sandboxed'], kept: [expect.stringContaining('could not read')] };
    expect(await starts.atOnce(['a', 'b', 'c'])).toEqual([again, again, OPEN]);
    expect(await starts.atOnce(['later'])).toEqual([OPEN]);
  });

  it('are each in the sandbox for what was read for them alone', async () => {
    onComputer({});
    for (const said of ['busy', 'gone']) vi.mocked(nativeSession).mockResolvedValueOnce(ok({ server: scriptedNativeServer({ call: () => Promise.resolve(err(said)) }), bin: '/pinned/codex', profile: '/private/profile' }));
    const starts = startsBut(), kept = (said: string): unknown => ({ ran: ['sandboxed'], kept: [expect.stringContaining(said)] });
    expect(await starts.atOnce(['a', 'b', 'c'])).toEqual([kept('busy'), kept('gone'), OPEN]);
    expect(await starts.atOnce(['later'])).toEqual([OPEN]);
  });
});
