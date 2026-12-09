// The macOS folder picker (§C11): a small JavaScript-for-Automation program `osascript` runs. It replaces
// `choose folder`, which ran inside osascript as a background process — the dialog floated free of the terminal,
// fell behind it at the first click, and Briefy kept taking keys under it, so nothing felt blocked (owner,
// 2026-09-24: "i want a picker like when everything gets blocked when a picker is opened"). This is the same
// Finder panel — `New Folder`, the sidebar, the last place you were — and three things more:
//  · it opens with the keys, and says `Add`;
//  · it stays in front of the terminal it was opened from: while that terminal is the app in front, the panel
//    floats over its windows, so a click on the terminal cannot bury it; go to another app and it drops back
//    like any window. macOS names the terminal in `__CFBundleIdentifier`; without one it only opens in front;
//  · it is Briefy's own child, so Esc in the cockpit takes it down (`add-repo.ts`) and it dies with Briefy.
// Measured on macOS 26 with Ghostty, 2026-09-24: opened active and key, stayed over Ghostty once Ghostty was
// brought forward, printed the folder on `Add` and nothing on `Cancel`.

/** `argv`: the prompt, then the bundle id of the terminal the panel belongs to (empty when unknown). It prints
 *  the chosen folder and nothing on a cancel. `runModal`'s answer comes back wrapped, so it is compared as a
 *  number — `==` on the two wrappers is never true, and every `Add` read as a cancel. */
export const MAC_PICKER = String.raw`ObjC.import('AppKit');
function run(argv) {
  const app = $.NSApplication.sharedApplication;
  const panel = $.NSOpenPanel.openPanel;
  const owner = argv[1];
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  panel.canChooseFiles = false;
  panel.canChooseDirectories = true;
  panel.canCreateDirectories = true;
  panel.allowsMultipleSelection = false;
  panel.hidesOnDeactivate = false;
  panel.message = argv[0];
  panel.prompt = 'Add';
  ObjC.registerSubclass({ name: 'BriefyFollow', methods: { 'tick:': { types: ['void', ['id']], implementation: function () {
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    const mine = owner !== '' && !front.isNil() && front.bundleIdentifier.js === owner;
    panel.level = mine ? $.NSFloatingWindowLevel : $.NSNormalWindowLevel;
    if (mine) panel.orderFrontRegardless;
  } } } });
  $.NSRunLoop.currentRunLoop.addTimerForMode($.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.15, $.BriefyFollow.alloc.init, 'tick:', $(), true), $.NSModalPanelRunLoopMode);
  app.activateIgnoringOtherApps(true);
  return Number(panel.runModal) === Number($.NSModalResponseOK) && !panel.URL.isNil() ? panel.URL.path.js : '';
}`;
