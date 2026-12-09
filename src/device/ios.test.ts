import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { Shell } from './channel.js';
import { cliDoor } from './idb.js';
import { crashReported, iosOn } from './ios.js';
import { onHost } from '../workers/jail-fixture.js';

/** The fixture's Home screen as `idb ui describe-all --nested --json` answered it on this Mac (2026-09-18), cut down. */
const TREE = JSON.stringify([{ type: 'Application', AXLabel: 'Briefy Fixture', AXValue: null, enabled: true, frame: { x: 0, y: 0, width: 402, height: 874 }, children: [
  { type: 'Heading', AXLabel: 'Home', AXValue: null, enabled: true, frame: { x: 24, y: 84, width: 354, height: 32 } },
  { type: 'StaticText', AXLabel: 'No rows yet', AXValue: null, enabled: true, frame: { x: 24, y: 128, width: 354, height: 16 } },
  { type: 'Button', AXLabel: 'Alert', AXValue: null, enabled: true, frame: { x: 24, y: 156, width: 354, height: 48 } },
  { type: 'TextField', AXLabel: 'Name', AXValue: 'Ada', AXUniqueId: 'name', enabled: false, frame: { x: 24, y: 200, width: 354, height: 48 } },
  { type: 'GenericElement', AXLabel: 'Add', AXValue: null, enabled: true, frame: { x: 80, y: 810, width: 80, height: 40 } },
  { type: 'Nonesuch', AXLabel: null, AXValue: null, enabled: true, frame: { x: 0, y: 0, width: 1, height: 1 } },
] }]);
const APPS = 'dev.briefy.fixture | Briefy Fixture | user | arm64 | Running | Not Debuggable | pid=36206\ncom.apple.Preferences | Settings | system | arm64 | Unknown | Not Debuggable | pid=None\n';

describe('iosOn', () => {
  it('speaks idb and simctl: the tree as nodes, taps and text and keys, an app launched and found in front, a crash report read', async () => {
    const calls: string[] = [];
    const sh: Shell = (file, args) => {
      const line = `${file} ${args.join(' ')}`;
      calls.push(line);
      if (line.includes('describe-all --nested')) return Promise.resolve(ok(TREE));
      if (line.includes('list-apps')) return Promise.resolve(ok(APPS));
      if (line.includes('describe --json')) return Promise.resolve(ok(JSON.stringify({ screen_dimensions: { width: 1206, height: 2622, density: 3, width_points: 402, height_points: 874 } })));
      if (line.includes('screenshot')) { writeFileSync(args[args.length - 1] ?? '', 'PNG'); return Promise.resolve(ok('')); }
      return Promise.resolve(ok(''));
    };
    const door = cliDoor(sh, 'idb', 'F4AD');
    expect(await door.screen()).toEqual({ ok: true, value: { w: 402, h: 874, scale: 3 } });
    const p = iosOn(sh, 'F4AD', door);
    const tree = await p.tree();
    expect(tree.ok && tree.value.map((n) => `${n.role} "${n.name}"${n.value === undefined ? '' : ` = ${n.value}`}${n.disabled === true ? ' disabled' : ''}${n.id === undefined ? '' : ` #${n.id}`}`)).toEqual(['application "Briefy Fixture"', 'heading "Home"', 'text "No rows yet"', 'button "Alert"', 'textbox "Name" = Ada disabled #name', 'element "Add"', 'other ""']);
    await p.tap({ x: 201, y: 180 });
    await p.swipe({ x: 200, y: 500 }, { x: 200, y: 300 });
    await p.text('Ada');
    await p.clear(2);
    await p.key('Enter');
    expect((await p.key('f13')).ok).toBe(false);
    await p.button('home');
    await p.launch('dev.briefy.fixture');
    await p.terminate('dev.briefy.fixture');
    await p.install('/tmp/x.app');
    await p.openUrl('dev.briefy.fixture://rows/1');
    const shot = await p.screenshot();
    expect(shot.ok && shot.value.toString()).toBe('PNG');
    expect(await p.running('dev.briefy.fixture')).toEqual(ok(true));
    expect(await p.running('com.apple.Preferences')).toEqual(ok(false));
    expect(await p.front()).toEqual(ok('dev.briefy.fixture'));
    expect(calls.filter((c) => !c.includes('describe') && !c.includes('list-apps') && !c.includes('screenshot')).map((c) => c.replace(' --udid F4AD', ''))).toEqual(['idb ui tap 201 180', 'idb ui swipe 200 500 200 300', 'idb ui text A', 'idb ui text d', 'idb ui text a', 'idb ui key-sequence 42 42', 'idb ui key-sequence 40', 'idb ui button HOME', 'xcrun simctl launch F4AD dev.briefy.fixture', 'xcrun simctl terminate F4AD dev.briefy.fixture', 'xcrun simctl install F4AD /tmp/x.app', 'xcrun simctl openurl F4AD dev.briefy.fixture://rows/1']);
    const broken = iosOn(sh, 'F4AD', cliDoor(() => Promise.resolve(ok('not json')), 'idb', 'F4AD'));
    expect((await broken.tree()).ok).toBe(false);
    const down = iosOn(sh, 'F4AD', cliDoor(() => Promise.resolve(err('idb ui: no companion')), 'idb', 'F4AD'));
    expect(await down.tree()).toEqual(err('idb ui: no companion'));
  });

  onHost('reads the newest crash report since the goal began that names the app, for its exception and signal', async () => {
    const dir = join(homedir(), 'Library', 'Logs', 'DiagnosticReports');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `BriefyFixture-test-${String(process.pid)}.ips`);
    const began = Date.now() - 1000;
    writeFileSync(file, `{"app_name":"BriefyFixture","bug_type":"309"}\n{"bundleInfo":{"CFBundleIdentifier":"dev.briefy.fixture"},"exception":{"codes":"0x0000000000000000, 0x0000000000000000","rawCodes":[0,0],"type":"EXC_CRASH","signal":"SIGABRT"}}`);
    try {
      expect(await crashReported('dev.briefy.fixture', began, 50)).toBe('the app crashed: EXC_CRASH (SIGABRT)');
      expect(await crashReported('dev.other', began, 50)).toBeNull();
      expect(await crashReported('dev.briefy.fixture', Date.now() + 60_000, 50)).toBeNull();
    } finally {
      rmSync(file, { force: true });
    }
  });
});
