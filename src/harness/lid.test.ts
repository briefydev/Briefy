// Lid-closed mode (`lid.ts`): the root script's decision, run for real in sh against a fake pmset in a temp folder —
// nothing here touches the machine's own sleep — and the daemon's heartbeat.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onHost } from '../workers/jail-fixture.js';
import { FRESH_S, lidFiles, lidHold, lidScript } from './lid.js';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

type Mac = { readonly power?: string; readonly therm?: string; readonly disabled?: 0 | 1 };
const AC = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true";
const BATTERY = (pct: number): string => `Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t${String(pct)}%; discharging; 4:00 remaining present: true`;
const COOL = 'Note: No thermal warning level has been recorded\nNote: No performance warning level has been recorded';

/** One run of the script: the home's files as given, a fake pmset that answers `mac` and logs each write. */
const runOnce = (o: { readonly want?: string; readonly beatAge?: number; readonly mac?: Mac; readonly linkWant?: true }): readonly string[] => {
  const root = mkdtempSync(join(tmpdir(), 'lid-'));
  made.push(root);
  const f = lidFiles(join(root, 'home'));
  mkdirSync(f.dir, { recursive: true });
  if (o.want !== undefined) {
    if (o.linkWant === true) { writeFileSync(join(root, 'elsewhere'), o.want); symlinkSync(join(root, 'elsewhere'), f.want); }
    else writeFileSync(f.want, o.want);
  }
  if (o.beatAge !== undefined) {
    writeFileSync(f.beat, '');
    const at = Date.now() / 1000 - o.beatAge;
    utimesSync(f.beat, at, at);
  }
  const mac = o.mac ?? {};
  writeFileSync(join(root, 'batt'), mac.power ?? AC);
  writeFileSync(join(root, 'therm'), mac.therm ?? COOL);
  writeFileSync(join(root, 'g'), mac.disabled === 1 ? ' SleepDisabled\t\t1\n' : ' standby 1\n');
  const pmset = join(root, 'pmset');
  writeFileSync(pmset, `#!/bin/sh\ncase "$1 $2" in\n  "-g batt") cat '${root}/batt' ;;\n  "-g therm") cat '${root}/therm' ;;\n  "-g ") cat '${root}/g' ;;\n  "-a disablesleep") echo "disablesleep $3" >> '${root}/writes' ;;\nesac\n`, { mode: 0o755 });
  const script = join(root, 'lid.sh');
  writeFileSync(script, lidScript(f.dir, pmset));
  execFileSync('/bin/sh', [script]);
  return existsSync(join(root, 'writes')) ? readFileSync(join(root, 'writes'), 'utf8').trim().split('\n') : [];
};

describe.runIf(process.platform === 'darwin')('the root script', () => {
  onHost('holds sleep off only with a fresh beat and a known word, on the charger', () => {
    expect(runOnce({ want: 'plugged', beatAge: 2 })).toEqual(['disablesleep 1']);
    expect(runOnce({ want: 'battery', beatAge: 2 })).toEqual(['disablesleep 1']);
    expect(runOnce({ want: 'plugged', beatAge: 2, mac: { disabled: 1 } })).toEqual([]);
  });

  onHost('puts normal sleep back when the beat is stale or missing, the word is unknown or a link, or nothing is wanted', () => {
    const held = { disabled: 1 as const };
    for (const o of [{ want: 'plugged', beatAge: FRESH_S + 5 }, { want: 'plugged' }, { want: 'always', beatAge: 2 }, { want: 'plugged; pmset -a disablesleep 1', beatAge: 2 }, { want: 'plugged', beatAge: 2, linkWant: true as const }, {}]) {
      expect(runOnce({ ...o, mac: held }), JSON.stringify(o)).toEqual(['disablesleep 0']);
    }
    expect(runOnce({ want: 'plugged', beatAge: FRESH_S + 5 })).toEqual([]);
  });

  onHost('on battery holds only when battery was chosen and the charge is above the floor', () => {
    expect(runOnce({ want: 'plugged', beatAge: 2, mac: { power: BATTERY(80), disabled: 1 } })).toEqual(['disablesleep 0']);
    expect(runOnce({ want: 'battery', beatAge: 2, mac: { power: BATTERY(80) } })).toEqual(['disablesleep 1']);
    expect(runOnce({ want: 'battery', beatAge: 2, mac: { power: BATTERY(6), disabled: 1 } })).toEqual(['disablesleep 0']);
  });

  onHost('lets the Mac sleep when it reports heat', () => {
    for (const therm of ['CPU_Speed_Limit \t= 70', 'Thermal warning level set to 2.']) {
      expect(runOnce({ want: 'plugged', beatAge: 2, mac: { therm, disabled: 1 } }), therm).toEqual(['disablesleep 0']);
    }
    expect(runOnce({ want: 'plugged', beatAge: 2, mac: { therm: 'CPU_Speed_Limit \t= 100' } })).toEqual(['disablesleep 1']);
  });
});

describe('the daemon’s heartbeat', () => {
  it('writes the chosen word and touches the beat while held, and nothing with lid mode off', async () => {
    const home = mkdtempSync(join(tmpdir(), 'lid-home-'));
    made.push(home);
    const f = lidFiles(home);
    const off = lidHold(home, 10)();
    await new Promise((r) => setTimeout(r, 40));
    off();
    expect(existsSync(f.want)).toBe(false);
    mkdirSync(f.dir, { recursive: true });
    writeFileSync(f.mode, 'battery');
    const release = lidHold(home, 10)();
    await expect.poll(() => existsSync(f.beat)).toBe(true);
    expect(readFileSync(f.want, 'utf8')).toBe('battery');
    release();
  });
});
