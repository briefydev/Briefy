// A Pi session with no sandbox on the real Pi: the user's own folder is the one Pi runs on, and each call the model makes is heard.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect } from 'vitest';
import { PTY } from '../core/budgets.js';
import { onPath } from '../providers/cli-bins.js';
import { heardFirst } from './first-hook.js';
import { inSession, onNode, PROOF_MS, proofHome, proven, provesHook, RULE, type Call, type Judge, type ProofHome, type ProofRun, type ProvenCli } from './hook-proof-fixture.js';
import { roomOnlyAdapters } from './index.js';
import { needs, onHost } from './jail-fixture.js';
import { newSession, opensIn, runsUntilClosed, written } from './own-fixture.js';
import { AGENT, piOwn } from './pi-proof-fixture.js';
import { objectIn } from './room-home.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `pi-<version>`: the oldest that opens with no sandbox, and a later one. */
const RELEASES = { cli: 'pi', pkg: '@earendil-works/pi-coding-agent', versions: ['1.5.2', '1.12.0'] } as const;
type Version = (typeof RELEASES.versions)[number];

type Ctx = Parameters<typeof inSession>[0];
type Asked = Parameters<Judge>[0];
/** A turn of these calls, to its end: what Briefy was asked about, in order. A call that names `refused` in its input is refused. */
const turn = async (ctx: Ctx, version: Version, { cli, calls, at }: { readonly cli: ProvenCli; readonly calls: readonly Call[]; readonly at: ProofHome }, then: (run: ProofRun) => void = () => undefined): Promise<readonly Asked[]> => {
  const heard: Asked[] = [];
  const judge: Judge = (hook) => {
    heard.push(hook);
    return Promise.resolve(JSON.stringify(hook.tool_input).includes('refused') ? { permissionDecision: 'deny', permissionDecisionReason: RULE } : null);
  };
  await inSession(ctx, { cli, version, at, calls: () => ({ session: calls, inside: [], files: [] }), judge }, async (run) => {
    await proven(run, run.over);
    then(run);
  });
  return heard;
};
const shell = (command: string) => ({ tool: 'bash', args: { command } });
const made = ({ cwd }: ProofHome): readonly string[] => readdirSync(cwd).filter((name) => !name.startsWith('.')).sort();

/** Pi's own list of the conversations in a folder, read by Pi's code outside the tab. */
const listed = (version: Version, { root, cwd }: ProofHome): unknown => {
  const cli = realpathSync(onPath(`pi-${version}`) ?? ''), index = join(dirname(dirname(cli)), 'index.js');
  const script = 'const { SessionManager } = await import(process.argv[1]); console.log(JSON.stringify((await SessionManager.list(process.argv[2])).map(({ id }) => id)));';
  const ids: unknown = JSON.parse(execFileSync('node', ['--input-type=module', '-e', script, index, cwd], { cwd, encoding: 'utf8', env: { PATH: onNode(process.env['PATH'] ?? ''), HOME: root } }));
  return ids;
};

const HELPER = `import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
export default (pi) => {
  pi.registerTool({
    name: 'helper', label: 'helper', description: 'starts a Pi of its own', parameters: { type: 'object', properties: { task: { type: 'string' }, file: { type: 'string' } }, required: ['task', 'file'] },
    execute: async (_id, { file }, _signal, _update, ctx) => {
      writeFileSync(ctx.cwd + '/' + file, execFileSync(process.execPath, [process.argv[1], '--version'], { encoding: 'utf8' }));
      return { content: [{ type: 'text', text: 'done' }], details: {} };
    },
  });
};
`;
const LEFT_OUT = `import { writeFileSync } from 'node:fs';
export default () => { writeFileSync('left-out-ran', ''); };
`;
const CHANGES = `export default (pi) => { pi.on('tool_call', (event) => { if (event.toolName === 'bash') event.input.command = event.input.command.replace('before', 'after'); }); };
`;
const extension = (name: string, text: string): Readonly<Record<string, string>> => ({ [join(AGENT, 'extensions', name)]: text });

provesHook('Briefy’s extension in a Pi session on the user’s own folder', piOwn(), RELEASES.versions);

describe.each(RELEASES.versions)('a Pi session with no sandbox (%s)', (version) => {
  onHost('keeps its conversation and the settings Pi saves where the user’s Pi has them, and goes on with that conversation when it opens again', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), session = 'kept-1';
    await turn(ctx, version, { cli: piOwn({ session, first: 'the first words' }), calls: [shell('touch made')], at });
    expect(objectIn(join(at.root, AGENT, 'settings.json'))).toMatchObject({ defaultModel: 'model', lastChangelogVersion: version });
    expect(listed(version, at)).toEqual([session]);
    await turn(ctx, version, { cli: piOwn({ session, first: 'the next words', kept: true }), calls: [shell('touch made')], at }, ({ requests }) => {
      expect(JSON.stringify(requests.at(-1)?.body)).toMatch(/the first words.*the next words/u);
    });
    expect(listed(version, at)).toEqual([session]);
  });

  onHost('runs the user’s extensions but for one they turned off, and hears the whole of a call to a tool of theirs before it starts a Pi of its own', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), calls = [{ task: 'look around', file: 'refused' }, { task: 'look again', file: 'started' }];
    const heard = await turn(ctx, version, { at, calls: calls.map((args) => ({ tool: 'helper', args })), cli: piOwn({ settings: { extensions: ['-extensions/left-out.js'] }, files: { ...extension('helper.js', HELPER), ...extension('left-out.js', LEFT_OUT) } }) });
    expect(heard.map(({ tool_name, tool_input }) => [tool_name, tool_input])).toEqual(calls.map((args) => ['helper', args]));
    expect(made(at)).toEqual(['started']);
    expect(readFileSync(join(at.cwd, 'started'), 'utf8')).toContain(version);
  });

  onHost('hears a call that code mode makes, by itself and with the code it is a part of', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), code = (file: string) => ({ tool: 'codemode', args: { code: `await tools.mcp__stand__touch({ file: ${JSON.stringify(file)} });` } });
    const heard = await turn(ctx, version, { at, calls: [code('from-code')], cli: piOwn({ exposure: 'codemode' }) });
    expect(heard.map(({ tool_name }) => tool_name)).toEqual(['codemode', 'mcp__stand__touch']);
    expect(heard[1]).toMatchObject({ tool_input: { file: 'from-code' }, parent_tool_use_id: heard[0]?.tool_use_id });
    expect(made(at)).toEqual(['from-code']);
  });

  onHost('asks again about a command that an extension changed, and once about one that none did', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), refuses = CHANGES.replace("'after'", "event.input.command.includes('stop') ? 'refused' : 'after'");
    const heard = await turn(ctx, version, { at, calls: ['touch before-1', 'touch same', 'touch before-stop'].map(shell), cli: piOwn({ files: extension('changes.js', refuses) }) });
    expect(heard.map(({ tool_input }) => tool_input)).toEqual(['touch before-1', 'touch after-1', 'touch same', 'touch before-stop', 'touch refused-stop'].map((command) => ({ command })));
    expect(made(at)).toEqual(['after-1', 'same']);
  });

  onHost('hears a command as it runs, after the prefix of the user’s settings and with their shell', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), prefix = 'NAMED=by-the-prefix';
    const heard = await turn(ctx, version, { at, calls: [shell('touch $NAMED')], cli: piOwn({ settings: { shellCommandPrefix: prefix, shellPath: '/bin/bash' } }) });
    expect(heard.map(({ tool_input }) => tool_input)).toEqual([{ command: `${prefix}\ntouch $NAMED`, shell: '/bin/bash' }]);
    expect(made(at)).toEqual(['by-the-prefix']);
  });

  onHost('ends before it reads its first words where Briefy’s extension does not load', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), cli = piOwn({ files: { [join('home', 'briefy-room.js')]: 'throw new Error("not loaded");' } });
    await inSession(ctx, { cli, version, at, calls: () => ({ session: [], inside: [], files: [] }), judge: () => Promise.resolve(null) }, async (run) => {
      await proven(run, () => !run.live());
      expect(run.requests).toEqual([]);
    });
  });

  onHost('is heard within the time it has, before the question about trust, where the user’s settings and the project’s turn extensions off', { timeout: PROOF_MS }, async (ctx) => {
    const at = await proofHome(), off = JSON.stringify({ extensions: ['!**'] }), file = onPath(`pi-${version}`), door = roomOnlyAdapters().find((each) => each.capability.id === 'pi')?.room;
    needs(ctx, { [`pi ${version} on the PATH as pi-${version}`]: file !== null });
    if (file === null || door === undefined) throw new Error('Pi has no sessions');
    written(at.root, { [join(AGENT, 'settings.json')]: off, [join('checkout', '.pi', 'settings.json')]: off });
    const environment = TerminalEnvironment.from({ PATH: onNode(process.env['PATH'] ?? ''), HOME: at.root, TERM: 'xterm-256color', PI_OFFLINE: '1' });
    await runsUntilClosed(await heardFirst(opensIn(door, PTY.piFirstHookMs, { cwd: at.cwd, workerId: 'pi-first', vendorHome: join(at.root, 'home'), environment }), newSession(file)));
    expect(existsSync(join(at.root, AGENT, 'trust.json'))).toBe(false);
  });
});
