// E162's baseline arm (BENCH_TOOL=cli): the first CLI run plainly, headless (`workers/print-run.ts`) — what Briefy
// and Agent Orchestrator both run underneath — in a fresh worktree of the fixture with the fixture's install, the
// line as its whole prompt, and its work committed as left for the oracle. BENCH_EFFORT pins the CLI's effort, as it
// sets Briefy's (`briefy-settings.ts benchModes`): unpinned, the two arms of 2026-11-15 ran at different efforts and no
// row could say so. A row says the effort and how it is known (`what-happened.ts effortFrom`).
import { printRun, printRunVersion, type RunSaid } from '../../workers/print-run.js';
import { codexPrintRun, codexPrintVersion } from '../../workers/print-run-codex.js';
import { inWorktree, RIVAL_BRIEFY_HOME, RIVAL_MODEL, RIVAL_MS, secondsSince, snapshot, type Arm } from './arms.js';
import { benchModes } from './briefy-settings.js';
import { addSplits, countUsages, NO_SPLIT, plus, splitUsages, type TokenCounts, type UsageSplit } from './usage-tokens.js';

type Effort = { readonly effort?: string; readonly effortFrom?: string };
type Session = RunSaid & Effort & { readonly legacyTokens: number | null; readonly usage: UsageSplit };

const codexSession = async (o: Parameters<typeof printRun>[0]): Promise<RunSaid & Effort> => {
  const out = await codexPrintRun({ ...o, writing: true });
  return { ...out, tokens: out.tokens ?? null, usd: null, touches: 0, models: out.models ?? [], effort: out.effort ?? 'CLI default (not reported)' };
};

/** The first CLI prints no effort: a pinned one is known because the bench passed it, an unpinned one stays unsaid. */
const plainSession = async (o: Parameters<typeof printRun>[0]): Promise<RunSaid & Effort> =>
  ({ ...(await printRun(o)), ...(o.effort === undefined ? {} : { effort: o.effort, effortFrom: 'pinned' }) });

/** Use the same vendor-aware formula as Briefy's ledger, retaining the former estimate for each rival. */
export const cliSession = async (o: Parameters<typeof printRun>[0] & { readonly readDenied?: readonly string[] }, tool = process.env['BENCH_TOOL']): Promise<Session> => {
  const accounting: { counts: TokenCounts | null; usage: UsageSplit } = { counts: null, usage: NO_SPLIT };
  const codex = tool === 'codex';
  const side = codex ? 'inside' : 'beside';
  const options = { ...o, onUsage: (usages: Parameters<typeof countUsages>[0]) => { accounting.counts = usages.length === 0 ? null : countUsages(usages, side); accounting.usage = splitUsages(usages, side); } };
  const out = await (codex ? codexSession(options) : plainSession(options));
  return { ...out, tokens: null, legacyTokens: null, ...accounting.counts, usage: accounting.usage };
};

/** L4's earlier session contributes to both totals and every model identity. Missing usage stays unknown. */
export const joinedSessions = (earlier: Session | null, said: Session): Session => earlier === null ? said : ({
  ...said, tokens: plus(earlier.tokens, said.tokens), legacyTokens: plus(earlier.legacyTokens, said.legacyTokens),
  usd: plus(earlier.usd, said.usd), usage: addSplits(earlier.usage, said.usage), models: [...new Set([...earlier.models, ...said.models])],
});

/** The version the plain tool says of itself, or null where it says none: read, never assumed. */
const toolVersion = (tool = process.env['BENCH_TOOL']): Promise<string | null> => (tool === 'codex' ? codexPrintVersion() : printRunVersion());

export const arm: Arm = {
  run: ({ repo, id, line, before, signal, onSession, home, readDenied }) => inWorktree({ repo, id, prefix: 'cli-arm-' }, async (dir, branch) => {
    const { effort } = benchModes();
    const permissions = process.env['BENCH_CLI_PERMISSIONS'] ?? 'auto';
    if (permissions !== 'auto' && permissions !== 'manual') throw new Error('BENCH_CLI_PERMISSIONS must be auto or manual');
    const run = (said: string) => cliSession({ cwd: dir, line: said, model: RIVAL_MODEL, timeoutMs: RIVAL_MS, home: home ?? RIVAL_BRIEFY_HOME, observe: true, permissionMode: permissions, ...(signal === undefined ? {} : { signal }), ...(effort === undefined ? {} : { effort }), ...(readDenied === undefined ? {} : { readDenied }) });
    // A session before this one (the ladder's L4): its own process, no `--continue` — what it keeps is what it wrote.
    const earlier = before === undefined ? null : await run(before);
    const started = performance.now();
    onSession?.('start', Date.now());
    const said = await run(line).finally(() => { onSession?.('end', Date.now()); });
    const seconds = secondsSince(started);
    snapshot(dir);
    return { ...joinedSessions(earlier, said), version: await toolVersion(), branch, seconds, result: null };
  }),
};
