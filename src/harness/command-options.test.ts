import { describe, expect, it } from 'vitest';
import { filedTask, offlineFront } from './fixture.js';
import { settingsHandlers } from './settings-handlers.js';
import { commandOptions } from './command-options.js';
import { scheduleCommand } from './every.js';
import { commandChoices, schedulePreviewResult } from '../core/command-options.js';

const yes = (): Promise<string> => Promise.resolve('schedule');

describe('guided command read-only data', () => {
  it('previews checkout removal by the task title and keeps its full consequences visible', async () => {
    const b = await offlineFront();
    const task = filedTask(b, 'Fix the sign-in flow. Keep the existing route.', { name: 'sign-in-flow' });
    const review = filedTask(b, 'You are reviewing a change.\nInternal evidence and instructions that do not belong in the cleanup preview.', { reviewOf: task, mode: 'review', branch: 'review/sign-in-flow', worktree: '' }, { kind: 'review', ref: task });
    const table = new Map(settingsHandlers(b));
    const reply = await table.get('command.preview')?.({ name: '/drop', values: { task: review } });
    expect(reply?.ok).toBe(true);
    if (!reply?.ok) throw new Error('No cleanup preview');
    const preview = schedulePreviewResult.parse(reply.value);
    expect(preview.valid).toBe(true);
    expect(preview.text).toContain(`Task #${review}: Review · sign-in-flow`);
    expect(preview.text).toContain('Remove checkout: no checkout\nDelete branch: review/sign-in-flow, here and on origin; git keeps the last commit\nClose its PR, if it has one');
    expect(preview.text).toContain('Because this task has not merged, its taught decisions will also be forgotten and earlier decisions restored where available.');
    expect(preview.text).not.toContain('Internal evidence');
    expect(b.store.task(review)).toMatchObject({ ok: true, value: { branch: 'review/sign-in-flow', worktree: '' } });
  });

  it('returns named schedules scoped to this folder and refuses an unknown source', async () => {
    const b = await offlineFront();
    await scheduleCommand(b.folder, ['night', 'Refresh', 'fixture'], { ask: yes });
    const table = new Map(settingsHandlers(b));
    const options = table.get('command.options');
    const reply = await options?.({ source: 'schedule' });
    expect(reply?.ok).toBe(true);
    if (reply?.ok) {
      const choices = commandChoices.parse(reply.value);
      expect(choices).toHaveLength(1);
      expect(choices[0]).toMatchObject({ value: '1', label: 'night · Refresh fixture' });
      expect(choices[0]?.description).toContain('First run:');
    }
    expect(await options?.({ source: 'secret' })).toMatchObject({ ok: false });
    expect(await table.get('schedule.preview')?.({ when: 'bad time' })).toMatchObject({ ok: true, value: { valid: false } });
  });
  it('returns no commands of a CLI where the chat is on none', async () => {
    expect(await new Map(settingsHandlers(await offlineFront())).get('command.options')?.({ source: 'command' })).toEqual({ ok: true, value: [] });
  });
  it('shows unavailable data as an error and never returns connection secrets', async () => {
    const b = await offlineFront();
    expect(await commandOptions(b, 'team', '')).toEqual({ ok: false, error: 'Connect Linear first, then choose a team.' });
    expect(await commandOptions(b, 'site', '')).toEqual({ ok: true, value: [] });
    expect(await commandOptions(b, 'turn', 'missing')).toMatchObject({ ok: false });
  });
  it('requires a supported action for previews and does not execute a write', async () => {
    const b = await offlineFront();
    const table = new Map(settingsHandlers(b));
    expect(await table.get('command.preview')?.({ name: '/drop', values: { task: 'missing' } })).toEqual({ ok: true, value: { valid: false, text: 'Choose an existing task.' } });
    const reply = await table.get('command.preview')?.({ name: '/export' });
    expect(reply?.ok).toBe(true);
    if (reply?.ok) {
      const preview = schedulePreviewResult.parse(reply.value);
      expect(preview.valid).toBe(true);
      expect(preview.text).toContain('AGENTS.md');
    }
    expect(await table.get('command.preview')?.({ name: '/made-up' })).toMatchObject({ ok: false });
  });
});
