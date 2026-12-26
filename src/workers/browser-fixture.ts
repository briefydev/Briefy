// One actual PNG captured by a stand-in browser, shared by the MCP and file-relay delivery tests.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ok, type Result } from '../core/result.js';
import type { Goals } from '../browser/goals.js';
import type { BrowserSession } from './browser.js';
import { fakeSession, tempDir } from './fixture.js';
import { workerDrive } from '../drive/worker.js';
import { NO_CLOCK } from '../drive/clock.js';
import type { SpawnOptions } from './adapter.js';
import type { BrowserAccess } from './browser-tool.js';
import type { GoalSeed } from './browsers.js';
import { createFlows } from '../drive/fixture.js';

/** A worker's channels where every card is allowed and every question goes unanswered. */
export const ALLOWS: Pick<SpawnOptions, 'onPermission' | 'onAsk'> = { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') };

/** A completed fixture goal preserves either the worker's answer or its refusal. */
export const goalResultFixture = (seen: Result<string, string>): Awaited<ReturnType<Goals['do']>> =>
  ok({ done: seen.ok, line: seen.ok ? seen.value : seen.error, findings: [], cost: { usd: 0, turns: 1 }, thoughtMs: 0, ...NO_CLOCK, why: '' });

export const browserAccessFixture = (doors: Partial<BrowserAccess>): BrowserAccess => ({
  session: () => Promise.resolve(null), goals: () => null, device: () => null, gate: () => null, ...doors,
});

export const goalMethodsFixture = (drive: Goals['do']): Pick<Goals, 'do' | 'check'> & { readonly read: () => Promise<never> } => ({
  do: drive, check: drive, read: () => Promise.reject(new Error('not a read')),
});

export const screenshotFixture = async (): Promise<{ readonly session: BrowserSession; readonly path: string; readonly png: string }> => {
  const path = join(await tempDir(), 'shot.png');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await writeFile(path, Buffer.from(png, 'base64'));
  return { path, png, session: { ...fakeSession().session, screenshot: () => Promise.resolve(ok(path)) } };
};

/** The same eye continuation through either established transport, with the real goal-tool wrapper. */
export const eyeDriveFixture = (png: string): BrowserAccess => {
  const drive = workerDrive();
  return browserAccessFixture({
    worker: () => drive,
    gate: () => ({ card: () => Promise.resolve(null), line: 'inspect' }),
    goals: () => ({
      do: async () => {
        const seen = await drive.zoom('read this screenshot', { mediaType: 'image/png', data: png }, 1);
        return goalResultFixture(seen);
      },
      check: () => Promise.reject(new Error('not a check')), read: () => Promise.reject(new Error('not a read')),
    }),
  });
};

/** The goal seed of a browser host on `profile`'s dial: nothing remembered, looked at or spent, and flows of its own. */
export const seedOn = (profile: ReturnType<GoalSeed['profile']> = 'manual'): (() => GoalSeed) => {
  const seed: GoalSeed = { profile: () => profile, memory: () => [], actedOf: () => [], flows: createFlows(), looks: null, sites: null, workflows: null, spent: () => 0, log: () => undefined };
  return () => seed;
};
