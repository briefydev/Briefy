// **A new user's film, through every surface that says it** (the owner, 2026-11-29: "we cant keep on fixing always, so try
// to understand root cause and fix it permanently"). Offline, with no model: a film task's real events — its verdict, its
// draft, its review, its take — and at each step what the chat's report, the chat's per-turn board, the screen's report,
// the board row, the take's offer and the conversation say of the film, each read the way it is read in the product: the
// daemon's off its store, a client's off the events it holds. A surface that leaves the film out, or says it is not kept
// or not saved where it is, fails here (`core/made.ts` is the one record and the one set of words they read).
import { describe, expect, it } from 'vitest';
import { appendFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { EventBus, KeptFile } from '../core/events.js';
import { madeHeld, type MadeHeld } from '../core/made.js';
import { REPLAYED_EVENTS, TASK_EVENT_LIMIT } from '../core/rpc.js';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import { boardText } from '../tools/board.js';
import type { Client } from '../ui/client.js';
import { formOf } from '../ui/forms.js';
import { offerRow, offersOf } from '../ui/offer.js';
import { openedView } from '../ui/opened-wire.js';
import { textOf } from '../ui/paint/model.js';
import { offerRows } from '../ui/screens/offer-card.js';
import { reportScreen } from '../ui/screens/report.js';
import { executionFor } from '../ui/verification.js';
import { tempDir } from '../workers/fixture.js';
import { recording } from './fixture.js';
import { saveDraft } from './kept-saved.js';
import { mergeTask, reportOf, revertMerge } from './results.js';
import { board, branchOf, git, keptBy, keptInStore, readyTask, type Ready } from './task-fixture.js';
import { verifiedCheck, verifiedRows } from './verified-check.js';
import { keptForReview } from './kept-shown.js';

const FILM = { seconds: 18, width: 1080, height: 1920, sound: true };
const MEASURES = '18.0 s · 1080×1920 · sound';
/** How much of the replay a client asks for on attach. */
const REPLAYED = 1000;

/** The types an events read asks for. */
const typesOf = (params: unknown): readonly string[] => {
  const asked: unknown = typeof params === 'object' && params !== null && 'types' in params ? params.types : [];
  return Array.isArray(asked) ? asked.filter((type): type is string => typeof type === 'string') : [];
};
/** The task's row as the board lists it. */
const listed = (r: Ready): unknown => ({ id: r.id, at: 1, updatedAt: 2, brief: 'make my first film', mode: 'run', state: board(r.store, r.id)?.state ?? 'done', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: 'did it', worktree: '', branch: board(r.store, r.id)?.branch ?? '', goalId: null, dependsOn: null, base: null, reviewOf: null });
/** A daemon's answers to the screen's report, off the task's row and its stored events, as `handlers.ts` answers them. */
const answering = (r: Ready): Pick<Client, 'call'> => ({ call: (method, params) => {
  const events = r.store.events(r.id, TASK_EVENT_LIMIT, typesOf(params));
  const answers: Readonly<Record<string, unknown>> = { 'task.events': events.ok ? events.value : [], 'board.report': board(r.store, r.id)?.report ?? null, 'board.list': [listed(r)] };
  return Promise.resolve(method in answers ? ok(answers[method]) : err(`unknown method: ${method}`));
} });

/** What every surface says of the task now — a client's own surfaces off what it is sent on attach or reconnect, the
 *  replay (`rpc.ts REPLAYED_EVENTS`), so an event the replay leaves out is a surface that goes blank by morning. */
const surfaces = async (r: Ready) => {
  const replayed = r.store.recent(REPLAYED_EVENTS, REPLAYED);
  const seen = (replayed.ok ? replayed.value : []).toSorted((a, b) => a.seq - b.seq);
  const held = seen.reduce<MadeHeld | undefined>((made, e) => madeHeld(made, e), undefined) ?? {};
  const taken = board(r.store, r.id)?.state === 'merged';
  const row = offerRow({ tasks: { [r.id]: { state: taken ? 'merged' : 'done', paused: { open: 0, since: null, ms: 0 }, landsOn: 'main', goal: '', mode: 'run', stage: '', summary: '' } } }, r.id, held);
  const chips = offersOf({ reply: `#${r.id} is ready.`, said: '', tasks: [row], selected: r.id });
  const view = await openedView(answering(r), { kind: 'report', arg: r.id, at: 0 }, () => ({ now: 0 }));
  const chat = reportOf(r.store, r.id);
  return {
    chat: chat.ok ? chat.value : chat.error,
    state: boardText(r.store, { all: true }),
    screen: view?.kind === 'report' ? reportScreen(view.report, 160).rows.map(textOf).join('\n') : '',
    row: executionFor(undefined, r.id, held),
    offer: offerRows(chips, { width: 220, peeks: () => null, lines: [], on: 0 }).map(textOf).join('\n'),
    news: seen.flatMap((e) => (e.type === 'task.saved' ? [formOf(e)] : [])).map((line) => (line?.kind === 'pair' ? `${line.subject} ${line.result}` : '')),
    review: keptForReview(r.store, r.id, '/home/artifacts'),
  };
};

/** A film task, its film kept and verified as the runner says it, and its draft saved as the runner saves it. */
const made = async (o: { readonly before?: (repo: string) => void } = {}): Promise<{ readonly r: Ready; readonly bus: EventBus; readonly film: KeptFile; readonly folder: string }> => {
  const film = await keptInStore(paths.artifacts, 'out/final.mp4', `a new user’s first film ${String(Math.random())}`, FILM);
  const r = await readyTask({ ...o, verification: keptBy([film]) }), { bus } = recording(r.store);
  // As the gate says it of a project whose first check came with the task (`verify.ts gateOf`).
  const contract = { name: 'checks', ok: true, evidence: '.briefy.json declares no checks · the branch added render, run as the task’s own: no gate until it lands' };
  bus.emit({ type: 'task.verified', taskId: r.id, passed: true, checks: [contract, ...keptBy([film]).checks].map(verifiedCheck) });
  await saveDraft({ store: r.store, bus }, r.repo, { taskId: r.id, head: git(r.repo, ['rev-parse', branchOf(r)]).trim(), v: keptBy([film]) });
  bus.emit({ type: 'task.reviewed', taskId: r.id, reviewTaskId: '', adapter: 'other-cli:model-b', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
  return { r, bus, film, folder: basename(realpathSync(r.repo)) };
};

describe('a new user’s film, as every surface says it', () => {
  it('is made, saved as a draft, offered, taken and kept as final — and nowhere said to be missing', async () => {
    const { r, bus, film, folder } = await made();
    const [name = ''] = readdirSync(join(r.repo, 'Exports', 'Drafts'));
    const draft = `Exports/Drafts/${name}`, copy = `artifacts/${film.at ?? ''}`;
    const ready = await surfaces(r);
    expect(ready.chat).toContain(`✓ render kept out/final.mp4`);
    expect(ready.chat).toContain(`out/final.mp4 — film, ${MEASURES}`);
    expect(ready.chat).toContain(`Briefy’s copy → ${copy}`);
    expect(ready.chat).toContain(`draft in your folder → ${draft}`);
    expect(ready.state).toContain(`made: film out/final.mp4 (${MEASURES}`);
    expect(ready.state).toContain(`a draft in your folder: ${draft}`);
    expect(ready.screen).toContain(`draft in your folder → ${draft}`);
    expect(ready.row).toContain('draft in your folder');
    expect(ready.offer).toContain(`Your film is ready — ${MEASURES} — saved as a draft: ${draft}. Keep it as final?`);
    expect(ready.offer).toContain('Keep it as final');
    expect(ready.news).toEqual([`✓ saved a draft in your ${folder} folder ${draft}`]);
    expect(ready.review).toContain(`out/final.mp4 (1 KB, 18.0 s 1080×1920 sound, sha256 ${film.sha256})`);
    for (const said of [ready.chat, ready.state, ready.screen, ready.row, ready.offer, ...ready.news]) expect(said).not.toMatch(/not saved|not kept|not in your folder|never kept/u);
    // Taken: the very draft is kept as final, under its name.
    const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
    const final = `Exports/Final/${name}`;
    expect(merged.ok ? merged.value : merged.error).toMatch(new RegExp(` · kept as final in your ${folder} folder: ${final.replaceAll('.', '\\.')}$`, 'u'));
    const kept = await surfaces(r);
    expect(kept.chat).toContain(`final in your folder → ${final}`);
    expect(kept.state).toContain(`kept as final in your folder: ${final}`);
    expect(kept.screen).toContain(`final in your folder → ${final}`);
    expect(kept.row).toContain('final in your folder');
    expect(kept.offer).not.toContain('Keep it as final');
    expect(kept.news).toEqual([`✓ saved a draft in your ${folder} folder ${draft}`, `✓ kept as final in your ${folder} folder ${final}`]);
    for (const said of [kept.chat, kept.state, kept.screen, kept.row, ...kept.news]) expect(said).not.toMatch(/not saved|not kept|not in your folder|never kept/u);
    // Undone: the take kept nothing after all, so nothing is said to be final — the draft is the version again.
    const undone = await revertMerge({ store: r.store, bus }, r.repo, r.id);
    expect(undone.ok ? '' : undone.error).toBe('');
    const back = await surfaces(r);
    expect([back.row, back.chat.includes(`draft in your folder → ${draft}`)]).toEqual(['draft in your folder', true]);
    for (const said of [back.chat, back.state, back.screen, back.row]) expect(said).not.toContain('final in your folder');
  });

  it('says plainly, everywhere, that nothing reached the person’s folder where Exports is a link — and that Briefy still keeps it', async () => {
    const away = await tempDir();
    const { r, bus } = await made({ before: (repo) => { appendFileSync(join(repo, '.git', 'info', 'exclude'), '/Exports/\n'); symlinkSync(away, join(repo, 'Exports')); } });
    const why = 'Exports is a link, so Briefy wrote nothing there';
    const refused = await surfaces(r);
    expect(refused.chat).toContain(`not saved to your folder — ${why} — Briefy still keeps it`);
    expect(refused.state).toContain(`not saved to your folder: ${why} — Briefy still keeps it`);
    expect(refused.screen).toContain(`not saved to your folder — ${why}`);
    expect(refused.row).toContain('not in your folder');
    expect(refused.offer).toContain(`Your film is ready — ${MEASURES} — not in your folder: ${why}. Keep it as final?`);
    expect(refused.news).toEqual([`✗ not saved to your folder ${why} — Briefy’s store keeps it at least 30 days after the task ends · /report ${r.id}`]);
    const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
    expect(merged.ok ? merged.value.endsWith(` · not saved to your folder: ${why} — Briefy’s store keeps it at least 30 days after the task ends · /report ${r.id}`) : merged.error).toBe(true);
    const after = await surfaces(r);
    expect(after.chat).toContain(`not kept as final — ${why} — Briefy still keeps it`);
    expect(after.row).toContain('not in your folder');
    expect(readdirSync(away)).toEqual([]);
  });

  // The read of the second build: the chat's report listed a check of the task's own among the project's, unmarked, so
  // `✓ render-short` read as one of them — and in the worker's own words, line breaks and all.
  it('says in the chat’s report the checks the task’s own .briefy.json added apart from the project’s, each name on one line', async () => {
    const short = await keptInStore(paths.artifacts, 'out/short.mp4', `a 30-second short ${String(Math.random())}`, { ...FILM, seconds: 30 });
    const r = await readyTask(), { bus } = recording(r.store);
    bus.emit({ type: 'task.verified', taskId: r.id, passed: true, ...verifiedRows({ checks: [{ name: 'render', ok: true, evidence: 'rendered' }], own: [{ name: 'render\nshort', ok: true, evidence: 'rendered', kept: [short] }] }) });
    const chat = reportOf(r.store, r.id);
    expect(chat.ok ? chat.value : chat.error).toContain(`\nchecks:\n  ✓ render — rendered\n\nthe task’s own checks:\n  ✓ render short kept out/short.mp4 1 KB ${short.sha256.slice(0, 8)} 30.0 s 1080×1920 sound\n`);
  });

  it('ticks only a plain pass in the chat’s report, and gives a note and a check that never ran their own marks', async () => {
    const r = await readyTask(), { bus } = recording(r.store);
    const rows = [{ name: 'committed', ok: true, evidence: 'clean' }, { name: 'project check', ok: true, warning: true as const, evidence: 'warning: no declared check ran' }, { name: 'checks', ok: true, ungated: true as const, evidence: 'ungated — no checks ran' }];
    bus.emit({ type: 'task.verified', taskId: r.id, passed: true, ungated: true, ...verifiedRows({ checks: rows }) });
    const chat = reportOf(r.store, r.id);
    expect(chat.ok ? chat.value : chat.error).toContain('\nchecks:\n  ✓ committed — clean\n  △ project check — warning: no declared check ran\n  ○ checks — ungated — no checks ran\n');
  });
});
