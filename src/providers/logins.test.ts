// Which sign-in, which command, which variable: the launch audit (2026-09-14) found a newcomer told only "log into a
// coding CLI or set an API key", in `briefy doctor` and in the answer a turn gets with no model. Vendor names are
// allowed here and nowhere else (R18), so the list lives here and both surfaces print it.
import { hostname } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { CHAT_WAYS, SIGN_IN_THEN, WORK_WAYS } from './logins.js';
import { offlineCandidate } from './offline.js';
import * as cliBins from './cli-bins.js';
import * as cliStatus from './claude-status.js';
import { NOTHING_SIGNED_IN } from './auth.js';
import { faulted } from '../core/fault.js';
import { NO_QUOTA, recordedHarness } from '../harness/fixture.js';
import { createRouteRefusals, workerLoginCheck } from '../harness/login-refused.js';
import { announce } from '../harness/legs.js';
import type { Placement } from '../harness/assign.js';

it.each([true, false])('refreshes session admission and recovery after boot signedIn=%s', async (bootSignedIn) => {
  const binary = vi.spyOn(cliBins.planInstallation, 'binary').mockReturnValue('/stand-in/claude');
  const status = vi.spyOn(cliStatus, 'claudeLogin').mockResolvedValue({ signedIn: true, how: 'claude.ai · max', plan: 'max' });
  const h = recordedHarness(), pick: Placement = { adapter: 'claude-code', model: 'chosen' };
  const resume = vi.fn((taskId: string) => {
    h.store.updateTask(taskId, { state: 'queued', summary: '' });
    h.bus.emit({ type: 'task.resumed', taskId });
    return Promise.resolve();
  });
  const check = workerLoginCheck({}, { ...NOTHING_SIGNED_IN, sessionLogin: bootSignedIn }, { store: h.store });
  const holds = createRouteRefusals({ ...h, ...check, quota: NO_QUOTA, current: () => pick, resume });
  const changed = (what: string) => { h.bus.emit({ type: 'settings.changed', what }); return holds.recheck(); };
  try {
    h.store.ensureTask('1', 'inspect the failure', 'investigate');
    expect(await holds.check({ taskId: '1', pick, mode: 'investigate' })).toBeNull();
    expect(status).toHaveBeenCalledExactlyOnceWith('/stand-in/claude');
    status.mockResolvedValue({ signedIn: false, how: null, plan: null });
    for (const [taskId, mode, last] of [['1', 'investigate', faulted('OAuth token expired', { cause: { kind: 'login' } })], ['2', 'review', undefined]] as const) {
      h.store.ensureTask(taskId, 'inspect the failure', mode);
      const refused = await holds.check({ taskId, pick, mode, ...(last === undefined ? {} : { last }) });
      if (refused === null) throw new Error('the refused session must hold its task');
      announce(h, taskId, refused, '');
      expect(h.store.task(taskId)).toMatchObject({ ok: true, value: { state: 'paused', taskPin: '' } });
    }
    const pending = h.asker.pending();
    expect(pending).toHaveLength(1);
    expect(h.seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
    expect(h.seen.filter((e) => e.type === 'task.alert' && e.wait?.kind === 'card').map((e) => e.type === 'task.alert' ? e.wait?.on : '')).toEqual([pending[0]?.questionId, pending[0]?.questionId]);
    await changed('unrelated setting');
    expect(resume).not.toHaveBeenCalled();
    expect(h.asker.pending()).toHaveLength(1);
    status.mockResolvedValue(null);
    await holds.recheck();
    expect(resume).not.toHaveBeenCalled();
    const alert = h.seen.filter((e) => e.type === 'task.alert').at(-1);
    expect(alert?.type === 'task.alert' ? alert.detail : '').toContain('status unavailable');
    status.mockResolvedValue({ signedIn: true, how: 'claude.ai · max', plan: 'max' });
    await changed('login');
    expect(resume).toHaveBeenNthCalledWith(1, '1', expect.stringContaining('vendor refused its login'));
    expect(resume).toHaveBeenNthCalledWith(2, '2', expect.stringContaining('signed out'));
    expect(resume).toHaveBeenCalledTimes(2);
    for (const taskId of ['1', '2']) expect(h.store.task(taskId)).toMatchObject({ ok: true, value: { state: 'queued', taskPin: '' } });
    expect(h.asker.pending()).toEqual([]);
    expect(h.store.goals()).toEqual({ ok: true, value: [] });
    expect(h.seen.filter((e) => e.type === 'task.failed')).toHaveLength(0);
  } finally { holds.stop(); h.asker.denyAll(); h.store.close(); status.mockRestore(); binary.mockRestore(); }
});

describe('the ways to give briefy a model', () => {
  it('names the command to run or the variable to set for every path detection reads', () => {
    for (const ways of [CHAT_WAYS, WORK_WAYS]) {
      for (const said of ['`claude auth login`', 'Claude Code', '`/key`', '`ollama serve`']) expect(ways.join('\n')).toContain(said);
      // One row each on the card at 80 columns.
      for (const way of ways) expect(way.replaceAll('`', '').length, way).toBeLessThanOrEqual(70);
    }
    // The chat runs on the Codex CLI's own login; its tasks run on the sign-in OpenAI gives Briefy.
    expect(CHAT_WAYS.join('\n')).toContain('`codex login`');
    expect(WORK_WAYS.join('\n')).toContain('`briefy login chatgpt`');
    // A server you add answers the chat and runs no task: only the chat's list offers it.
    expect([CHAT_WAYS, WORK_WAYS].map((ways) => ways.filter((way) => way.includes('`/model add <name> <url> [KEY_ENV]`')).length)).toEqual([1, 0]);
    for (const variable of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) expect(SIGN_IN_THEN).toContain(variable);
    // No restart (2026-12-11): it said "`briefy restart` for a CLI login or a variable", false since logins are read live.
    expect(SIGN_IN_THEN).toContain('No restart needed');
    expect(SIGN_IN_THEN).toContain('kept in Briefy needs `briefy restart`');
  });

  it('is what a turn with no model answers, with when no restart is needed instead of "before starting the daemon"', async () => {
    let text = '';
    const stream = offlineCandidate().open().stream({ model: 'no model', prefix: '', messages: [], tools: [], maxOutputTokens: 1, effort: 'none' });
    for await (const e of stream) if (e.type === 'delta') text += e.text;
    for (const way of CHAT_WAYS) expect(text).toContain(way);
    expect(text).toContain(SIGN_IN_THEN);
    expect(text).not.toContain('before starting the daemon');
    expect(text).toContain('No model is signed in');
    // Task row 49: through `briefy --host`, "on this machine" read as the machine the screen is on.
    expect(text).toContain(`on ${hostname()}, where Briefy’s daemon runs`);
    expect(text).not.toContain('this machine');
  });
});
