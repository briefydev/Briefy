import { describe, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { androidOn, nodesOfXml } from './android.js';
import type { Shell } from './channel.js';

/** What `uiautomator dump` — and the helper's `/dump_xml` — write for the fixture's Add screen, cut down. */
const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,2340]">
  <node index="0" text="Add" resource-id="" class="android.widget.TextView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[66,231][1014,319]" heading="true" />
  <node index="1" text="Ada" resource-id="" class="android.widget.EditText" package="dev.briefy.fixture" content-desc="Name" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="true" scrollable="false" long-clickable="true" password="false" selected="false" bounds="[66,352][1014,470]" />
  <node index="2" text="" resource-id="" class="android.widget.EditText" package="dev.briefy.fixture" content-desc="" hint="Note" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="true" password="false" selected="false" bounds="[66,503][1014,621]" />
  <node index="3" text="" resource-id="" class="android.view.ViewGroup" package="dev.briefy.fixture" content-desc="Save" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[66,654][1014,788]">
    <node index="0" text="Save" resource-id="" class="android.widget.TextView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[490,690][590,752]" />
  </node>
  <node index="4" text="Dark" resource-id="dev.briefy.fixture:id/dark" class="android.widget.Switch" package="dev.briefy.fixture" content-desc="" checkable="true" checked="false" clickable="true" enabled="false" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[66,800][1014,900]" />
  <node index="5" text="Hidden &amp; gone" resource-id="" class="android.widget.TextView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][0,0]" visible-to-user="false" />
  <node index="7" text="" resource-id="" class="android.view.View" package="dev.briefy.fixture" content-desc="Crash" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[864,2163][1080,2277]">
    <node index="0" text="Crash" resource-id="" class="android.widget.TextView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[924,2194][1020,2245]" />
  </node>
  <node index="8" text="" resource-id="" class="android.view.ViewGroup" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,900][500,1000]">
    <node index="0" text="" resource-id="" class="android.widget.ImageView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,900][100,1000]" />
    <node index="1" text="Start" resource-id="" class="android.widget.TextView" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[100,900][500,1000]" />
  </node>
  <node index="6" text="" resource-id="android:id/parentPanel" class="android.widget.LinearLayout" package="dev.briefy.fixture" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[100,900][980,1400]" />
</node>
</hierarchy>`;

describe('nodesOfXml', () => {
  it('reads the hierarchy as nodes: a heading by its flag, a field by its class with its words and its hint, a pressable group as a button, a switch with its state, an alert panel, and nothing invisible', () => {
    const nodes = nodesOfXml(XML);
    expect(nodes.map((n) => `${n.role} "${n.name}"${n.value === undefined ? '' : ` = ${n.value}`}${n.checked === undefined ? '' : n.checked ? ' on' : ' off'}${n.disabled === true ? ' disabled' : ''}`)).toEqual(['application "dev.briefy.fixture"', 'group ""', 'heading "Add"', 'textbox "Name" = Ada', 'textbox "Note"', 'button "Save"', 'text "Save"', 'switch "Dark" off disabled', 'button "Crash"', 'text "Crash"', 'button "Start"', 'image ""', 'text "Start"', 'dialog ""']);
    expect(nodes[3]?.box).toEqual({ x: 66, y: 352, w: 948, h: 118 });
    expect(nodes[7]?.id).toBe('dev.briefy.fixture:id/dark');
    expect(nodesOfXml('<hierarchy/>')).toEqual([]);
  });
});

describe('androidOn', () => {
  it('speaks adb: the tree by dump or by the helper, taps and text and keys as input, an app by monkey and force-stop, the crash buffer read for the app', async () => {
    const calls: string[] = [];
    const sh: Shell = (file, args) => {
      calls.push(`${file} ${args.join(' ')}`);
      const line = args.join(' ');
      if (line.endsWith('cat /sdcard/briefy-tree.xml')) return Promise.resolve(ok(XML));
      if (line.includes('logcat -b crash')) return Promise.resolve(ok('E/AndroidRuntime: FATAL EXCEPTION: main\nE/AndroidRuntime: Process: dev.briefy.fixture, PID: 4242\nE/AndroidRuntime: com.facebook.react.common.JavascriptException: boom: the fixture crashed on purpose\n'));
      if (line.includes('pidof')) return Promise.resolve(ok(''));
      if (line.includes('dumpsys activity')) return Promise.resolve(ok('  topResumedActivity=ActivityRecord{u0 dev.briefy.fixture/.MainActivity t12}\n'));
      if (line.includes('resolve-activity')) return Promise.resolve(ok('priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\ndev.briefy.fixture/.MainActivity\n'));
      return Promise.resolve(ok(''));
    };
    const p = androidOn(sh, 'emulator-5554', 'adb', { kind: 'dump' });
    const tree = await p.tree();
    expect(tree.ok && tree.value.length).toBe(14);
    await p.tap({ x: 540, y: 721 });
    await p.text('Ada Lovelace');
    await p.clear(3);
    await p.key('enter');
    expect((await p.key('f13')).ok).toBe(false);
    await p.launch('dev.briefy.fixture');
    await p.terminate('dev.briefy.fixture');
    await p.openUrl('dev.briefy.fixture://rows/1');
    expect(await p.running('dev.briefy.fixture')).toEqual(ok(false));
    expect(await p.front()).toEqual(ok('dev.briefy.fixture'));
    expect(await p.crash('dev.briefy.fixture', 0)).toBe('com.facebook.react.common.JavascriptException: boom: the fixture crashed on purpose');
    expect(await p.crash('dev.other', 0)).toBeNull();
    expect(calls.map((c) => c.replace('adb -s emulator-5554 ', ''))).toEqual(['shell uiautomator dump /sdcard/briefy-tree.xml', 'shell cat /sdcard/briefy-tree.xml', 'shell input tap 540 721', 'shell input text Ada%sLovelace', 'shell input keyevent KEYCODE_MOVE_END KEYCODE_DEL KEYCODE_DEL KEYCODE_DEL', 'shell input keyevent KEYCODE_ENTER', 'shell cmd package resolve-activity --brief dev.briefy.fixture', 'shell am start -W -n dev.briefy.fixture/.MainActivity', 'shell am force-stop dev.briefy.fixture', 'shell am start -a android.intent.action.VIEW -d dev.briefy.fixture://rows/1', 'shell pidof dev.briefy.fixture', 'shell dumpsys activity activities', 'logcat -b crash -d -v brief', 'logcat -b crash -d -v brief']);
    // The helper's door: one GET on the forwarded port, the token in the query.
    const helped = androidOn(sh, 'emulator-5554', 'adb', { kind: 'helper', port: 1, token: 't' });
    const nobody: Result<readonly unknown[], string> = await helped.tree();
    expect(!nobody.ok && nobody.error).toContain('the accessibility helper did not answer');
  });
});
