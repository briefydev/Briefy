// The Linear door: off until a key and a team are both there; each open issue labelled `briefy` taken once, by what the
// store keeps of it — filed through the front's door, then said on the issue — and its PR fixes it.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ok } from '../core/result.js';
import { bootHarness, issueDoor, recordedHarness, type TestHarness } from './fixture.js';
import { linearRef, takeLinear } from './linear.js';
import type { Dial } from '../clients/linear.js';
import { linearSaid } from './linear-said.js';
import { proofBody } from './pr-body.js';
import { tempDir } from '../workers/fixture.js';
import { join } from 'node:path';

type Sent = { readonly key: string; readonly query: string; readonly variables: Record<string, unknown> };
const sentShape = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) });
const ON_IT = 'On it — Briefy is working on this';
type Issue = { readonly id: string; readonly identifier: string; readonly title: string; readonly description: string | null };
const ISSUES: readonly Issue[] = [
  { id: 'i1', identifier: 'ENG-12', title: 'Add a dark mode toggle', description: 'In settings.' },
  { id: 'i2', identifier: 'ENG-13', title: 'Taken on another machine', description: null },
  { id: 'i3', identifier: 'ENG-14', title: 'On the second page', description: '' },
];

/** Linear by script: the open issues a page of two at a time, those a comment's words are on, a comment taken, and who
 *  the key is — every request kept. Another Briefy's words are on ENG-13. */
const linearOf = (o: { readonly refuse?: string; readonly issues?: readonly Issue[] } = {}): { readonly dial: Dial; readonly sent: Sent[]; readonly down: { why: string } } => {
  const sent: Sent[] = [], down = { why: o.refuse ?? '' };
  const page = (variables: Record<string, unknown>): unknown => {
    const issues = o.issues ?? ISSUES;
    const all = variables['mark'] === undefined ? issues : issues.filter((i) => variables['mark'] === ON_IT && i.id === 'i2');
    const from = variables['after'] === 'c2' ? 2 : 0;
    return { data: { issues: { nodes: all.slice(from, from + 2), pageInfo: { hasNextPage: all.length > from + 2, endCursor: all.length > from + 2 ? 'c2' : null } } } };
  };
  const dial: Dial = (_url, init) => {
    const body = sentShape.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
    const headers = new Headers(init?.headers);
    sent.push({ key: headers.get('authorization') ?? '', query: body.query, variables: body.variables });
    if (down.why !== '') return Promise.resolve(Response.json({ errors: [{ message: down.why }] }, { status: 400 }));
    if (body.query.startsWith('query Open')) return Promise.resolve(Response.json(page(body.variables)));
    if (body.query.startsWith('query Who')) return Promise.resolve(Response.json({ data: { viewer: { name: 'Ada' }, teams: { nodes: [{ key: 'ENG', name: 'Engineering' }] } } }));
    return Promise.resolve(Response.json({ data: { commentCreate: { success: true } } }));
  };
  return { dial, sent, down };
};

/** The Linear look on a new store, with the key and the team bound unless `o` unbinds one. */
const taking = (l: ReturnType<typeof linearOf>, o: { readonly key?: null; readonly team?: null } = {}) => {
  const h = bootHarness(), filed: string[] = [];
  const looks = takeLinear({ store: h.store, bus: h.bus, key: () => (o.key === null ? null : 'lin_api_k'), team: () => Promise.resolve(o.team === null ? null : 'ENG'), file: () => issueDoor(h, filed), dial: l.dial, everyMs: 3_600_000 });
  return { h, filed, looks };
};
const comments = (l: ReturnType<typeof linearOf>): readonly Record<string, unknown>[] => l.sent.filter((s) => s.query.startsWith('mutation Say')).map((s) => s.variables);
const alerts = (h: TestHarness): readonly string[] => h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []));

describe('the Linear door', () => {
  it('asks Linear nothing until a key and a team are both there', async () => {
    const l = linearOf(), keyless = taking(l, { key: null }), teamless = taking(l, { team: null });
    await keyless.looks.tick();
    await teamless.looks.tick();
    expect(l.sent).toEqual([]);
    expect([keyless.filed, teamless.filed]).toEqual([[], []]);
  });

  it('takes each open issue once, on every page: filed through the front, kept with its task, said on it — the key sent as Linear wants it', async () => {
    const l = linearOf(), { h, filed, looks } = taking(l);
    await looks.tick();
    expect(l.sent.every((s) => s.key === 'lin_api_k')).toBe(true);
    expect(l.sent.slice(0, 2).map((s) => s.variables)).toEqual([{ team: 'ENG', label: 'briefy', after: null }, { team: 'ENG', label: 'briefy', after: 'c2' }]);
    // ENG-13 carries another Briefy's words, which Linear's own filter finds however many comments it has.
    expect(filed).toEqual([`Add a dark mode toggle

In settings.

${linearRef('ENG-12')}
Fixes ENG-12`, `On the second page



${linearRef('ENG-14')}
Fixes ENG-14`]);
    expect(h.store.taskIssue('1')).toEqual(ok({ tracker: 'linear', id: 'i1', closes: 'Fixes ENG-12' }));
    expect(comments(l)).toEqual([{ issueId: 'i1', body: `${ON_IT}, as its task 1; its pull request will close this issue.` }, { issueId: 'i3', body: `${ON_IT}, as its task 2; its pull request will close this issue.` }]);
    // Linear finds Briefy's words on neither issue it took (a comment deleted, or edited): both are still this store's,
    // so nothing is filed or said again.
    await looks.tick();
    looks.stop();
    expect([filed.length, comments(l).length, alerts(h)]).toEqual([2, 2, []]);
  });

  it('says a read Linear refused as a failure, once, and takes nothing', async () => {
    const l = linearOf({ refuse: 'Authentication required, not authenticated' }), { h, filed, looks } = taking(l);
    await looks.tick();
    await looks.tick();
    expect([filed, alerts(h)]).toEqual([[], ['Linear issues of ENG: the open issues could not be read, so none is taken — Linear said: Authentication required, not authenticated']]);
    l.down.why = '';
    await looks.tick();
    looks.stop();
    expect(filed).toHaveLength(2);
  });

  it('files a long issue with how much of it is shown and where the rest is, cut on a line and never inside an emoji', async () => {
    const description = `${'a requirement on its own line\n'.repeat(133)}${'x'.repeat(8)}😀 and the last requirement`;
    const { filed, looks } = taking(linearOf({ issues: [{ id: 'i9', identifier: 'ENG-99', title: 'Long', description }] }));
    await looks.tick();
    looks.stop();
    const shown = filed[0]?.split('\n\n')[1] ?? '';
    expect(shown.split('\n').at(-1)).toBe(`[3930 of ${String(description.length)} characters shown; the rest is on ${linearRef('ENG-99')}]`);
    expect([shown.length <= 4000, description.startsWith(shown.split('\n[')[0] ?? 'no'), filed[0]?.endsWith(`${linearRef('ENG-99')}\nFixes ENG-99`)]).toEqual([true, true, true]);
  });

  it('closes the issue through its PR: the body says the Fixes line of the issue kept for it, or an older filing’s own', () => {
    const h = recordedHarness();
    const brief = `Add a dark mode toggle\n\n${linearRef('ENG-12')}`;
    for (const id of ['7', '8']) if (!h.store.ensureTask(id, brief, 'implement').ok) throw new Error('no task row');
    expect(h.store.fileIssue('7', { tracker: 'linear', id: 'i1', closes: 'Fixes ENG-12' }).ok).toBe(true);
    h.bus.emit({ type: 'task.created', taskId: '8', brief, compiled: null, closes: 'Fixes ENG-12' });
    for (const id of ['7', '8']) expect(proofBody(h.store, { id, brief, summary: 'Added it.' }).startsWith('Fixes ENG-12')).toBe(true);
  });
});

describe('/linear', () => {
  const deps = async (l: ReturnType<typeof linearOf>, key = 'lin_api_k'): Promise<Parameters<typeof linearSaid>[1] & { readonly h: ReturnType<typeof bootHarness> }> => {
    const h = bootHarness();
    return { h, store: h.store, ask: () => Promise.resolve(key), folder: '/r', dial: l.dial, config: join(await tempDir(), 'config.json') };
  };

  it('keeps a key Linear knows, sealed, and binds this folder to a team it has', async () => {
    const d = await deps(linearOf());
    expect(await linearSaid(['connect'], d)).toBe('linear: connected as Ada, the key sealed on this machine — /linear team <KEY> picks the team whose issues labelled briefy become work here: ENG (Engineering)');
    expect(d.h.store.doorOf('linear')).toBe('lin_api_k');
    expect(await linearSaid(['team', 'des'], d)).toBe('linear: no team des — ENG (Engineering)');
    expect(await linearSaid(['team', 'eng'], d)).toContain('issues labelled briefy in ENG (Engineering) become work here');
    expect(await linearSaid([], d)).toBe('linear: connected; issues labelled briefy in ENG become work here');
    expect(await linearSaid(['off'], d)).toContain('this repo takes no more issues from ENG');
    expect(await linearSaid(['forget'], d)).toBe('linear: the key is forgotten — no repo asks Linear anything now');
    expect(d.h.store.doorOf('linear')).toBeNull();
  });

  it('keeps nothing Linear refuses', async () => {
    const d = await deps(linearOf({ refuse: 'Authentication required, not authenticated' }));
    expect(await linearSaid(['connect'], d)).toBe('linear: not kept — Linear said: Authentication required, not authenticated');
    expect(d.h.store.doorOf('linear')).toBeNull();
  });
});
