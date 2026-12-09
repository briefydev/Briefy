// Part E item 3, split 2 — a question asked on a **pseudo-terminal** is answered, not walled.
//
// The SDK path has answered questions since P1 (`claude-stream.test.ts`). The terminal path had no branch for
// the question tool at all: it fell through to the wall for tools that hand the screen to a developer, or past
// it to a permission card — a card asking whether a worker may *ask*, which under full-auto nobody is there to
// answer. The worker then sat on the vendor's own prompt, on a screen briefy types into and never reads back,
// until the turn died at `turnTimeoutMs`.
//
// So the two paths now share one sentence (`answersFor`) in two shapes. This file drives the terminal one
// through `preToolVerdict`, which is the whole of what the hook answers with — no terminal under it, because a
// ruling that needs `script(1)` before it can be asked what it says is a ruling nothing proves.
import { describe, expect, it } from 'vitest';
import { ASK_TOOL } from './claude-stream.js';
import { unjailed } from './jail.js';
import { preToolVerdict, type PreTool } from './pty-worker.js';
import { recorded } from './fixture.js';
import type { Hook } from './hooks.js';
import type { Decision } from './adapter.js';

const REPORT = '/facts/report.json';
const QUESTION = 'Which limiter should the retry path use?';
const OPTIONS = [{ label: 'the shared token bucket' }, { label: 'a per-route bucket' }];

/** What the vendor's own question tool carries, as the hook hands it over. */
const ASKED = { questions: [{ question: QUESTION, options: OPTIONS }] };

type Room = { readonly rule: (hook: { readonly tool: string; readonly input?: unknown }) => Promise<{ readonly decision: string; readonly reason: string }>; readonly asked: readonly { readonly question: string; readonly options: readonly string[] }[]; readonly cards: readonly string[] };


const room = (o: { readonly askTool?: string; readonly forbid?: string; readonly present?: true; readonly gate?: Decision } = {}): Room & { readonly present: readonly (true | undefined)[] } => {
  const { asked, cards, onAsk, onPermission: recordedPermission } = recorded();
  const present: (true | undefined)[] = [];
  const onPermission: PreTool['onPermission'] = async (req) => {
    present.push(req.present);
    const recordedAnswer = await recordedPermission(req);
    return o.gate ?? recordedAnswer;
  };
  const deps: PreTool = {
    cwd: '/tmp/wt',
    factsDir: '/tmp/home/facts',
    reportPath: REPORT,
    reporting: new Set(['TodoWrite']),
    // The wall the question tool used to fall into, still here for the tools it is actually about.
    asksDeveloper: new Map([['ExitPlanMode', 'nobody is at this terminal to approve a plan']]),
    ...(o.askTool === undefined ? {} : { askTool: o.askTool }),
    forbid: (name) => (o.forbid === undefined || name !== o.forbid ? null : `never run ${name}`),
    // No jail's lines in the way: what is asked here is the question tool's own path (task row 106 adds the lines).
    jail: unjailed(),
    onPermission,
    onAsk,
    ...(o.present === undefined ? {} : { present: o.present }),
  };
  return {
    asked,
    cards,
    present,
    rule: async (hook) => {
      const answer = await preToolVerdict(deps, { hook_event_name: 'PreToolUse', transcript_path: '/t', tool_name: hook.tool, tool_input: hook.input ?? {} } satisfies Extract<Hook, { hook_event_name: 'PreToolUse' }>);
      return { decision: answer.permissionDecision, reason: answer.permissionDecisionReason ?? '' };
    },
  };
};

describe('a question with options, on the terminal path', () => {
  it('is answered, and the answer comes back as the reason the call was refused', async () => {
    const r = room({ askTool: ASK_TOOL });
    const ruled = await r.rule({ tool: ASK_TOOL, input: ASKED });
    // The tool never runs — there is nothing for it to draw on — and a deny's reason is the one channel the
    // vendor reads prose back from, so the refusal *is* the answer.
    expect(ruled.decision).toBe('deny');
    expect(ruled.reason).toContain('a per-route bucket');
    expect(ruled.reason).toContain('do not ask again');
  });

  it('reaches the answerer with the worker’s own question and labels, and raises no card of its own', async () => {
    // Nobody in full-auto is there to say whether a worker may *ask*, so a card here is a turn that dies.
    const r = room({ askTool: ASK_TOOL });
    await r.rule({ tool: ASK_TOOL, input: ASKED });
    expect(r.asked).toEqual([{ question: QUESTION, options: ['the shared token bucket', 'a per-route bucket'] }]);
    expect(r.cards).toEqual([]);
  });

  it('says the same thing the stream path says, so a worker never learns two different answers', async () => {
    // One sentence, two shapes (R7). The words are `answersFor`'s and neither path writes its own.
    const r = room({ askTool: ASK_TOOL });
    const ruled = await r.rule({ tool: ASK_TOOL, input: { nothing: true } });
    expect(ruled.reason).toBe('nobody is at this terminal to answer: put the question in your report’s open_questions, take the safer option and carry on');
  });

  it('leaves a vendor with no question tool exactly where it was', async () => {
    // `askTool` is absent for a vendor that has no such tool, and an absent one must not swallow a call whose
    // name happens to match nothing — it goes on to the card it always did.
    const r = room();
    expect(await r.rule({ tool: ASK_TOOL, input: ASKED })).toMatchObject({ decision: 'allow' });
    expect(r.asked).toEqual([]);
    expect(r.cards).toEqual([`${ASK_TOOL} {"questions":[{"question":"${QUESTION}","options":[{"label":"the shared token bucket"},{"label":"a per-route bucket"}]}]}`]);
  });
});

describe('what answering a question did not move', () => {
  it('keeps the report file ours, ahead of everything', async () => {
    const r = room({ askTool: ASK_TOOL });
    expect(await r.rule({ tool: 'Write', input: { file_path: REPORT } })).toMatchObject({ decision: 'allow' });
    expect(r.cards).toEqual([]);
  });

  it('keeps the never-rules binding before any of it', async () => {
    const r = room({ askTool: ASK_TOOL, forbid: 'Bash' });
    expect(await r.rule({ tool: 'Bash', input: { command: 'rm -rf /' } })).toEqual({ decision: 'deny', reason: 'forbidden by rule: never run Bash' });
  });

  it('and keeps the wall for the tools that really do want the developer’s screen', async () => {
    // A question is answerable; a plan gate on a terminal nobody watches is not. One sentence per tool, and
    // this item moved exactly one of them.
    const r = room({ askTool: ASK_TOOL });
    expect(await r.rule({ tool: 'ExitPlanMode' })).toEqual({ decision: 'deny', reason: 'nobody is at this terminal to approve a plan' });
  });
});

// Task row 7: the developer at the worker's own terminal. The vendor's question and plan are theirs to answer in
// the pane — Briefy answers neither and walls neither — and a call Briefy would have raised a card for is the
// vendor's own prompt instead. The rules still bind first.
describe('with the developer at the terminal', () => {
  it('lets the vendor ask its own question and show its own plan, and answers neither itself', async () => {
    const r = room({ askTool: ASK_TOOL, present: true });
    expect(await r.rule({ tool: ASK_TOOL, input: ASKED })).toMatchObject({ decision: 'allow' });
    expect(await r.rule({ tool: 'ExitPlanMode' })).toMatchObject({ decision: 'allow' });
    expect(r.asked).toEqual([]);
    expect(r.cards).toEqual([]);
  });

  it("asks through the vendor's own prompt where Briefy would have raised a card, and says the developer is there", async () => {
    const r = room({ askTool: ASK_TOOL, present: true, gate: 'ask' });
    expect(await r.rule({ tool: 'Bash', input: { command: 'git push' } })).toEqual({ decision: 'ask', reason: '' });
    expect(r.present).toEqual([true]);
  });

  it('still refuses by rule first, and a worker with nobody at it is asked as before', async () => {
    expect(await room({ askTool: ASK_TOOL, present: true, forbid: 'Bash' }).rule({ tool: 'Bash', input: { command: 'rm -rf /' } })).toEqual({ decision: 'deny', reason: 'forbidden by rule: never run Bash' });
    const nobody = room({ askTool: ASK_TOOL });
    await nobody.rule({ tool: 'Bash', input: { command: 'git push' } });
    expect(nobody.present).toEqual([undefined]);
  });
});
