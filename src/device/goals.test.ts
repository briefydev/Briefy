import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { createFlows } from '../drive/fixture.js';
import type { Outcome } from '../drive/drive.js';
import type { Result } from '../core/result.js';
import type { Shell } from './channel.js';
import { deviceGoalsOn } from './goals.js';

const APP = 'dev.fixture';
const button = (name: string, y: number): string => `<node index="0" text="${name}" resource-id="" class="android.widget.Button" package="${APP}" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,${String(y)}][400,${String(y + 80)}]" />`;
const SCREEN = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="${APP}" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][400,800]">${button('Send', 100)}${button('Add', 300)}</node></hierarchy>`;
const ANSWERS: readonly (readonly [part: string, answer: string])[] = [
  ['simctl list', '{"devices":{}}'],
  ['devices -l', 'List of devices attached\nemulator-5554 device product:sdk model:Fixture transport_id:1\n'],
  ['wm size', 'Physical size: 400x800\n'],
  ['wm density', 'Physical density: 160\n'],
  ['cat /sdcard/briefy-tree.xml', SCREEN],
  ['pidof', '4242\n'],
  ['dumpsys activity', `  topResumedActivity=ActivityRecord{u0 ${APP}/.MainActivity t12}\n`],
  ['resolve-activity', `priority=0\n${APP}/.MainActivity\n`],
];
const LOOK = 'look at the page before doing any of them again';

describe('a phone goal’s presses', () => {
  /** A goal of two presses on a scripted emulator, stopped as its first press lands where `stops`. */
  const goalOn = async ({ stops }: { readonly stops: boolean }): Promise<{ readonly ended: Result<Outcome, string>; readonly taps: () => number; readonly kept: readonly (readonly [taps: number, said: string])[] }> => {
    const stop = new AbortController(), kept: (readonly [number, string])[] = [];
    let taps = 0;
    const sh: Shell = (_file, args) => {
      const line = args.join(' ');
      if (line.includes('input tap')) { taps += 1; if (stops) stop.abort(); }
      return Promise.resolve(ok(ANSWERS.find(([part]) => line.includes(part))?.[1] ?? ''));
    };
    const plan = JSON.stringify({ steps: [{ step: 'tap', name: 'Send', does: 'changes' }, { step: 'tap', name: 'Add', does: 'changes' }] });
    const goals = deviceGoalsOn({
      sh, tools: { adb: 'adb', idb: 'idb' }, helper: 'never', mode: 'browse', signal: stop.signal, pressed: (said) => { kept.push([taps, said]); },
      flows: createFlows(), workflows: null, choose: () => Promise.resolve(''),
      once: () => Promise.resolve(stop.signal.aborted ? err('stopped') : ok(plan)), cheap: () => Promise.resolve(stop.signal.aborted ? err('stopped') : ok('{"pass": true}')),
      profile: () => 'full-auto', memory: () => [], card: () => Promise.resolve('allowed'), question: () => Promise.resolve(''), spent: () => 0, log: () => undefined,
    });
    return { ended: await goals.do('send it', APP), taps: () => taps, kept };
  };

  it('are told before the run that makes them, and a stop in the middle leaves the one that ran and starts no other', async () => {
    const g = await goalOn({ stops: true });
    expect(g.taps()).toBe(1);
    expect(g.ended.ok && g.ended.value.done).toBe(false);
    expect(g.kept[0]).toEqual([0, expect.stringMatching(new RegExp(`^these may have run: [^;]*"Send"[^;]* · ${LOOK}$`, 'u'))]);
    expect(g.kept.at(-1)).toEqual([1, expect.stringMatching(new RegExp(`^these steps ran on the page, their effect not confirmed: [^;]*"Send"[^;]* · ${LOOK}$`, 'u'))]);
  });

  it('are no news once the goal is done', async () => {
    const g = await goalOn({ stops: false });
    expect([g.taps(), g.ended.ok && g.ended.value.done, g.kept.at(-1)]).toEqual([2, true, [2, '']]);
  });
});
