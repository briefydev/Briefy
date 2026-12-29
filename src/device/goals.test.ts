import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { createFlows } from '../drive/fixture.js';
import type { Flows } from '../drive/flows.js';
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

type Asked = Omit<Parameters<typeof deviceGoalsOn>[0], 'tools' | 'helper' | 'mode' | 'workflows' | 'choose' | 'profile' | 'memory' | 'card' | 'question' | 'spent' | 'log'> & Partial<Pick<Parameters<typeof deviceGoalsOn>[0], 'log'>>;
/** The goals on a scripted emulator whose user allows everything. */
const goalsWith = (o: Asked): ReturnType<typeof deviceGoalsOn> => deviceGoalsOn({
  tools: { adb: 'adb', idb: 'idb' }, helper: 'never', mode: 'browse', workflows: null, choose: () => Promise.resolve(''),
  profile: () => 'full-auto', memory: () => [], card: () => Promise.resolve('allowed'), question: () => Promise.resolve(''), spent: () => 0, log: () => undefined, ...o,
});
/** The emulator's answers, each line heard first; `heard` may answer in their place. */
const emulator = (heard: (line: string) => string | undefined): Shell => (_file, args) => {
  const line = args.join(' ');
  return Promise.resolve(ok(heard(line) ?? ANSWERS.find(([part]) => line.includes(part))?.[1] ?? ''));
};

describe('a phone goal’s presses', () => {
  /** A goal of two presses on a scripted emulator, stopped as its first press lands where `stops`. */
  const goalOn = async ({ stops }: { readonly stops: boolean }): Promise<{ readonly ended: Result<Outcome, string>; readonly taps: () => number; readonly kept: readonly (readonly [taps: number, said: string])[] }> => {
    const stop = new AbortController(), kept: (readonly [number, string])[] = [];
    let taps = 0;
    const sh = emulator((line) => { if (line.includes('input tap')) { taps += 1; if (stops) stop.abort(); } return undefined; });
    const plan = JSON.stringify({ steps: [{ step: 'tap', name: 'Send', does: 'changes' }, { step: 'tap', name: 'Add', does: 'changes' }] });
    const goals = goalsWith({
      sh, signal: stop.signal, pressed: (said) => { kept.push([taps, said]); }, flows: createFlows(),
      once: () => Promise.resolve(stop.signal.aborted ? err('stopped') : ok(plan)), cheap: () => Promise.resolve(stop.signal.aborted ? err('stopped') : ok('{"pass": true}')),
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

describe('a phone goal held as one conversation', () => {
  const SEND = { steps: [{ step: 'tap', ref: 'e1', does: 'changes', outcome: 'sends it' }], done: { answer: 'Sent.', shows: ['Sent to Ann'] } };
  /** One goal on a phone that shows "Sent to Ann" once Send was tapped; `moves` is what the model answers. */
  const talked = async (moves: readonly unknown[], o: { readonly flows: Flows; readonly may?: string }) => {
    const { may } = o;
    const said: string[] = [], logged: string[] = [], left = [...moves];
    let taps = 0;
    const sh = emulator((line) => {
      if (line.includes('input tap')) taps += 1;
      return taps > 0 && line.includes('cat /sdcard/briefy-tree.xml') ? SCREEN.replace('</node></hierarchy>', `${button('Sent to Ann', 600)}</node></hierarchy>`) : undefined;
    });
    const planned = (): Promise<Result<string, string>> => Promise.resolve(err('nothing is planned here'));
    const goals = goalsWith({
      sh, flows: o.flows, once: planned, cheap: planned, log: (line) => { logged.push(line); },
      converse: (tool) => Promise.resolve(ok({
        on: 'a CLI · its model · effort low', signal: () => new AbortController().signal, close: () => Promise.resolve(),
        ...(may === undefined ? {} : { may: () => Promise.resolve(may === '' ? null : { by: 'needs user' as const, said: may }), cost: () => `$${String(said.length)}.00` }),
        say: ({ text }) => { said.push(text); const move = left.shift(); return Promise.resolve(move === undefined ? err({ why: 'no more', over: true }) : ok({ move: tool.shape.parse(move) })); },
      })),
    });
    const ended = await goals.do('send it to Ann', APP);
    return { done: ended.ok && ended.value.done, line: ended.ok ? ended.value.line : ended.error, taps, said, logged };
  };

  it('taps, is proven by the screen, and is made again without the model the next time', async () => {
    const flows = createFlows(), first = await talked([SEND], { flows });
    expect(first.said[0]).toContain('button "Send" [e1]');
    expect([first.done, first.taps], first.line).toEqual([true, 1]);
    expect(first.logged.filter((line) => line.includes('held on'))).toEqual(['device: held on a CLI · its model · effort low']);
    const again = await talked([], { flows });
    expect([again.done, again.taps, again.said], again.line).toEqual([true, 1, []]);
  });

  it('says what a key paid, and asks nothing more once the day has no room', async () => {
    const done = await talked([SEND], { flows: createFlows(), may: '' });
    expect([done.done, done.line]).toEqual([true, expect.stringContaining(' · $1.00')]);
    const held = await talked([SEND], { flows: createFlows(), may: 'raise the limit' });
    expect([held.done, held.taps, held.said, held.line]).toEqual([false, 0, [], expect.stringMatching(/The user has to: raise the limit\..* · \$0\.00$/u)]);
  });

  it('and the planner find none of each other’s kept acts', async () => {
    const flows = createFlows(), key = { hands: 'device', origin: APP, goal: 'send it to Ann' };
    await talked([SEND], { flows });
    expect([flows.get(key), flows.get({ ...key, hands: 'device acts' })?.steps.length]).toEqual([null, 2]);
    const planned = createFlows();
    planned.put(key, { start: APP, steps: [{ step: 'tap', name: 'Send', role: 'button', does: 'changes' }], prints: [null], requests: [] });
    const asked = await talked([SEND], { flows: planned });
    expect([asked.said.length, asked.taps, planned.get(key)?.steps.length], asked.line).toEqual([1, 1, 1]);
  });
});
