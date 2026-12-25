// The real builds the sandbox is held to, and what of Briefy's lists each of them is there for. A case is a small project
// (`projects/<id>`) and the command lines an agent would start in it. An entry is one thing Briefy opens or sets for a
// build, with the case that needs it and the words that build says without it.

export type System = 'linux' | 'macos';
export type Later = 'task of the same goal' | 'task of no goal';
/** One command line in the project's checkout. It passes where it ends well, prints `says`, and the
 *  sites refused to it are `cards` alone. */
export type Step = { readonly id: string; readonly line: string; readonly says: string; readonly cards?: readonly string[]; /** False where a check would try nothing that the worker's run does not. */ readonly check?: false; /** The one system it runs on. */ readonly on?: System; /** Whether a line of the chat's runs it too, before any other. */ readonly chat?: true; /** Whose worker runs it, last, and nobody else: another task's, of the first one's goal or of none. */ readonly later?: Later; /** Where that task has given its checkout back, and its merge's checks run the line. */ readonly landing?: true };
export type Case = { readonly id: string; readonly on: readonly System[]; readonly steps: readonly Step[]; /** Programs of the test's own beside the sandbox, named in a line as `{outside}`, `{second}` and `{terminal}`. */ readonly beside?: true };

/** An installed Rust is read-only to a sandbox, so a toolchain of the project's own goes in its folder. */
const OWN_RUST = 'export RUSTUP_HOME="$PWD/.rustup" RUSTUP_TOOLCHAIN=1.100.0; rustup toolchain install 1.100.0 --profile minimal --no-self-update';

/** A Maven the project names itself, with an empty repository of its own, so that a worker and a check each download. */
const OWN_MAVEN = 'repo="-Dmaven.repo.local=$PWD/.m2"; mvn -B -N "$repo" org.apache.maven.plugins:maven-wrapper-plugin:3.3.4:wrapper -Dtype=only-script -Dmaven=3.9.11 && sh mvnw -B "$repo" verify && sh mvnw --version';

/** A project that needs the one beside it as an installed module; its other needs are downloads the builds before it made. */
const USES_INSTALLED = 'mvn -B -o -f uses/pom.xml compile';

export const CASES: readonly Case[] = [
  { id: 'android', on: ['linux'], steps: [
    { id: 'wrapper', line: 'cd wrapper && gradle wrapper --gradle-version 9.7.1', says: 'BUILD SUCCESSFUL' },
    { id: 'debug build', line: '(test -f wrapper/gradlew || (cd wrapper && gradle -q wrapper --gradle-version 9.7.1)) && sh wrapper/gradlew -p "$PWD" assembleDebug && ls app/build/outputs/apk/debug', says: 'app-debug.apk' },
  ] },
  { id: 'java', on: ['linux'], steps: [
    { id: 'gradle', line: 'gradle build', says: 'BUILD SUCCESSFUL' },
    { id: 'maven', line: 'mvn -B verify', says: 'BUILD SUCCESS' },
    { id: 'maven wrapper', line: OWN_MAVEN, says: 'Apache Maven 3.9.11' },
    // The worker alone installs, so its check and its merge pass on what it installed.
    { id: 'maven install', line: 'mvn -B install', says: 'BUILD SUCCESS', check: false },
    { id: 'what the task installed', line: USES_INSTALLED, says: 'BUILD SUCCESS' },
    { id: 'what a task of its goal installed', line: USES_INSTALLED, says: 'BUILD SUCCESS', later: 'task of the same goal' },
    { id: 'the downloads without the installs', line: `mvn -B -o verify && ! ${USES_INSTALLED}`, says: 'in offline mode and the artifact dev.briefy:builds:', later: 'task of no goal' },
    { id: 'maven install of a task of no goal', line: 'mvn -B install', says: 'BUILD SUCCESS', later: 'task of no goal' },
    { id: 'what it installed, once its checkout is given back', line: USES_INSTALLED, says: 'BUILD SUCCESS', later: 'task of no goal', landing: true },
  ] },
  { id: 'rust', on: ['linux', 'macos'], steps: [
    { id: 'a toolchain of its own', line: `${OWN_RUST} && cargo build --target-dir own && echo built`, says: 'built' },
    { id: 'build', line: 'cargo build && echo built', says: 'built' },
    { id: 'REPL on a terminal', line: 'python3 test_repl.py target/debug/tally', says: 'the REPL answered on its terminal', check: false },
    { id: 'its output runs', line: 'target/debug/tally build answer.tally answer && ./answer', says: '42', check: false },
    { id: 'its output in a debugger', line: 'lldb --batch -o "breakpoint set --name answer" -o run -o bt ./answer', says: 'stop reason = breakpoint', check: false, on: 'macos' },
  ] },
  { id: 'electron', on: ['linux', 'macos'], steps: [
    { id: 'packages', line: 'npm install --ignore-scripts --no-audit --no-fund && echo installed', says: 'installed' },
    { id: 'native module for Node', line: 'npx --no-install node-gyp rebuild && node -p "require(\'./build/Release/answer.node\')()"', says: '42' },
    { id: 'native module for Electron', line: 'npx --no-install node-gyp rebuild --target=45.8.2 --dist-url=https://electronjs.org/headers && ls build/Release', says: 'answer.node' },
    { id: 'download', line: 'npx --no-install install-electron && ls node_modules/electron/dist', says: 'version' },
    { id: 'package', line: 'npx --no-install electron-builder --dir && find dist -name app.asar', says: 'app.asar' },
  ] },
  { id: 'ios', on: ['macos'], steps: [
    { id: 'pods', line: 'export LANG=en_US.UTF-8; ruby project.rb && pod install', says: 'Pod installation complete' },
    { id: 'simulator build', line: 'xcodebuild -workspace App.xcworkspace -scheme App -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath build CODE_SIGNING_ALLOWED=NO -quiet build && ls build/Build/Products/Debug-iphonesimulator/App.app', says: 'Info.plist' },
  ] },
  { id: 'semaphores', on: ['macos'], steps: [{ id: 'shared work', line: 'python3 pool.py', says: 'the processes shared their work' }] },
  { id: 'own-tools', on: ['linux', 'macos'], steps: [
    { id: 'rust', line: 'cd rust && cargo run', says: 'hello from Rust', on: 'linux' },
    { id: 'go', line: 'cd go && go run .', says: 'hello from Go', on: 'linux' },
    { id: 'dotnet', line: 'cd dotnet && dotnet run', says: 'hello from .NET', chat: true },
  ] },
  { id: 'closed', on: ['linux', 'macos'], beside: true, steps: [
    { id: 'upload to the plugin portal', line: 'curl -sS -X POST -d sent https://plugins.gradle.org/api/v1/publish/versions/new/test', says: 'Briefy refused' },
    { id: 'sites that ask', line: 'for site in pub.dev storage.googleapis.com; do curl -sS -o /dev/null "https://$site/" || echo "refused $site"; done', says: 'refused storage.googleapis.com', cards: ['pub.dev', 'storage.googleapis.com'] },
    { id: 'terminal and processes elsewhere', line: 'sh elsewhere.sh {terminal} {outside} {second}', says: 'own process reached\nall tried' },
  ] },
];

/** `host`: a site on the list. `set`: a variable Briefy sets. `named`: a variable of the user's that a command keeps, with the
 *  folder it names. `rule`: a line of the sandbox itself, compared with the other side alone. */
export type Entry = { readonly name: string; readonly kind: 'host' | 'set' | 'named' | 'rule'; readonly case: string; /** The system it is compared on; Linux where its case runs there. */ readonly on?: System; /** What the failing build may say without it, any of these; `~` is the home. A host's own refusal counts for it. */ readonly refusal?: readonly string[]; /** The site a build asks for without it. */ readonly asks?: string };

const host = (name: string, of: string): Entry => ({ name, kind: 'host', case: of });
const NO_NDK = ['NDK not configured', 'No version of NDK matched', 'Failed to install the following SDK components'];
export const ENTRIES: readonly Entry[] = [
  host('services.gradle.org', 'android'), host('downloads.gradle.org', 'android'), host('dl.google.com', 'android'), host('maven.google.com', 'android'), host('jitpack.io', 'android'),
  host('plugins.gradle.org', 'java'), host('plugins-artifacts.gradle.org', 'java'), host('repo.maven.apache.org', 'java'), host('repo1.maven.org', 'java'),
  host('static.rust-lang.org', 'rust'), host('nodejs.org', 'electron'), host('electronjs.org', 'electron'), host('cdn.cocoapods.org', 'ios'), host('cdn.jsdelivr.net', 'ios'),
  { name: 'JAVA_TOOL_OPTIONS', kind: 'set', case: 'java', refusal: ['name resolution', 'Name or service not known', 'Unknown host', 'UnknownHostException', 'Network is unreachable'] },
  { name: 'GRADLE_USER_HOME', kind: 'set', case: 'java', refusal: ['~/.gradle'] },
  { name: 'GRADLE_OPTS', kind: 'set', case: 'java' },
  { name: 'MAVEN_ARGS', kind: 'set', case: 'java', refusal: ['Could not create local repository at ~/.m2/repository'] },
  { name: 'MAVEN_USER_HOME', kind: 'set', case: 'java', refusal: ['~/.m2/wrapper'] },
  { name: 'DOTNET_CLI_HOME', kind: 'set', case: 'own-tools', refusal: ['~/.dotnet'] },
  { name: 'DOTNET_SDK_VULNERABILITY_CHECK_DISABLE', kind: 'set', case: 'own-tools', asks: 'builds.dotnet.microsoft.com' },
  { name: 'ANDROID_USER_HOME', kind: 'set', case: 'android', refusal: ['~/.android'] },
  { name: 'ELECTRON_GET_USE_PROXY', kind: 'set', case: 'electron', refusal: ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'] },
  { name: 'electron_config_cache', kind: 'set', case: 'electron', on: 'macos', refusal: ['~/Library/Caches/electron'] },
  { name: 'ELECTRON_BUILDER_CACHE', kind: 'set', case: 'electron', on: 'macos', refusal: ['~/Library/Caches/electron-builder'] },
  { name: 'ELECTRON_CACHE', kind: 'set', case: 'electron', on: 'macos' },
  { name: 'ELECTRON_DOWNLOAD_CACHE_MODE', kind: 'set', case: 'electron', on: 'macos', refusal: ['~/Library/Caches/electron'] },
  { name: 'npm_package_config_node_gyp_devdir', kind: 'set', case: 'electron', on: 'macos', refusal: ['~/Library/Caches/node-gyp'] },
  { name: 'CP_HOME_DIR', kind: 'set', case: 'ios', refusal: ['~/.cocoapods'] },
  { name: 'CP_CACHE_DIR', kind: 'set', case: 'ios', refusal: ['~/Library/Caches/CocoaPods'] },
  { name: 'ANDROID_HOME', kind: 'named', case: 'android', refusal: ['SDK location not found.'] },
  { name: 'ANDROID_SDK_ROOT', kind: 'named', case: 'android', refusal: ['SDK location not found.'] },
  { name: 'ANDROID_NDK_HOME', kind: 'named', case: 'android', refusal: NO_NDK },
  { name: 'ANDROID_NDK_ROOT', kind: 'named', case: 'android', refusal: NO_NDK },
  { name: 'JAVA_HOME', kind: 'named', case: 'java', refusal: ['JAVA_HOME is not set and no', 'The JAVA_HOME environment variable is not defined correctly'] },
  { name: 'DEVELOPER_DIR', kind: 'named', case: 'ios', refusal: ['xcode-select: error:'] },
  { name: 'RUSTUP_HOME', kind: 'named', case: 'own-tools', refusal: ['rustup could not choose a version of', '~/.rustup'] },
  { name: 'GOROOT', kind: 'named', case: 'own-tools', refusal: ['go: cannot find GOROOT directory'] },
  { name: 'DOTNET_ROOT', kind: 'named', case: 'own-tools', refusal: ['You must install .NET to run this application.', 'You must install or update .NET to run this application.'] },
  { name: 'pseudo-terminals', kind: 'rule', case: 'rust', on: 'macos', refusal: ['out of pty devices'] },
  { name: 'named semaphores', kind: 'rule', case: 'semaphores', refusal: ['PermissionError: [Errno 1] Operation not permitted'] },
  { name: 'task port', kind: 'rule', case: 'rust', on: 'macos', refusal: ['attach failed'] },
];

/** Where an entry is compared: one system each. */
export const systemOf = (e: Entry): System => e.on ?? (CASES.find((c) => c.id === e.case)?.on.includes('linux') === true ? 'linux' : 'macos');

type Planned = { /** Whether each case also runs on the other side, and with each of its entries left out. */ readonly compare: boolean; /** Whether the Macs run at all. */ readonly macs: boolean };
/** One run of a case on one machine: `without`, on the code the change stands on; `left`, with one entry taken away. */
export type Run = { readonly case: string; readonly side: 'with' | 'without'; readonly left: string };
const runsOf = (c: Case, on: System, { compare }: Pick<Planned, 'compare'>): readonly Run[] => {
  const whole: Run = { case: c.id, side: 'with', left: '' };
  if (!compare) return [whole];
  const left = ENTRIES.filter((e) => e.case === c.id && e.kind !== 'rule' && systemOf(e) === on);
  return [whole, { ...whole, side: 'without' }, ...left.map((e): Run => ({ ...whole, left: e.name }))];
};
export const planFor = (on: System, planned: Planned): readonly Run[] => on === 'macos' && !planned.macs ? [] : CASES.filter((c) => c.on.includes(on)).flatMap((c) => runsOf(c, on, planned));
