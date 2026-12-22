// The Linear door (plan step 2c): off until a key and a team are both there; each open issue labelled `briefy` taken
// once — said on the issue first, filed through the front's door, answered with the ack — and its PR fixes it.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bootHarness, recordedHarness } from './fixture.js';
import { linearRef, takeLinear, type Dial } from './linear.js';
import { linearSaid } from './linear-said.js';
import { proofBody } from './pr-body.js';
import { tempDir } from '../workers/fixture.js';
import { join } from 'node:path';

type Sent = { readonly key: string; readonly query: string; readonly variables: Record<string, unknown> };
const sentShape = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) });
const ISSUES = [
  { id: 'i1', identifier: 'ENG-12', title: 'Add a dark mode toggle', description: 'In settings.', comments: { nodes: [] } },
  { id: 'i2', identifier: 'ENG-13', title: 'Taken before', description: null, comments: { nodes: [{ body: 'On it — Briefy is working on this; its pull request will close this issue.' }] } },
];

/** Linear by script: the open issues, a comment taken, and who the key is — every request kept. */
const linearOf = (o: { readonly refuse?: string; readonly issues?: readonly unknown[] } = {}): { readonly dial: Dial; readonly sent: Sent[] } => {
  const sent: Sent[] = [];
  const dial: Dial = (_url, init) => {
    const body = sentShape.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
    const headers = new Headers(init?.headers);
    sent.push({ key: headers.get('authorization') ?? '', query: body.query, variables: body.variables });
    if (o.refuse !== undefined) return Promise.resolve(Response.json({ errors: [{ message: o.refuse }] }, { status: 400 }));
    if (body.query.startsWith('query Open')) return Promise.resolve(Response.json({ data: { issues: { nodes: o.issues ?? ISSUES } } }));
    if (body.query.startsWith('query Who')) return Promise.resolve(Response.json({ data: { viewer: { name: 'Ada' }, teams: { nodes: [{ key: 'ENG', name: 'Engineering' }] } } }));
    return Promise.resolve(Response.json({ data: { commentCreate: { success: true } } }));
  };
  return { dial, sent };
};

describe('the Linear door', () => {
  it('asks Linear nothing until a key and a team are both there', async () => {
    const l = linearOf();
    const filed: string[] = [];
    const file = (): ((line: string) => Promise<string>) => (line) => Promise.resolve((filed.push(line), '→ implement #7'));
    await takeLinear({ key: () => null, team: () => Promise.resolve('ENG'), file, dial: l.dial, everyMs: 3_600_000 }).tick();
    await takeLinear({ key: () => 'lin_api_k', team: () => Promise.resolve(null), file, dial: l.dial, everyMs: 3_600_000 }).tick();
    expect(l.sent).toEqual([]);
    expect(filed).toEqual([]);
  });

  it('takes each open issue once: said on it first, filed through the front, answered with the ack — the key sent as Linear wants it', async () => {
    const l = linearOf();
    const filed: string[] = [];
    const looks = takeLinear({ key: () => 'lin_api_k', team: () => Promise.resolve('ENG'), file: () => (line, said) => Promise.resolve((filed.push(line, said.closes), '→ implement #7: Add a dark mode toggle; the brief follows')), dial: l.dial, everyMs: 3_600_000 });
    await looks.tick();
    looks.stop();
    expect(l.sent.every((s) => s.key === 'lin_api_k')).toBe(true);
    expect(l.sent[0]?.variables).toEqual({ team: 'ENG', label: 'briefy' });
    expect(filed).toEqual([`Add a dark mode toggle\n\nIn settings.\n\n${linearRef('ENG-12')}`, 'Fixes ENG-12']);
    const said = l.sent.filter((s) => s.query.startsWith('mutation Say')).map((s) => s.variables);
    expect(said).toEqual([{ issueId: 'i1', body: 'On it — Briefy is working on this; its pull request will close this issue.' }, { issueId: 'i1', body: '→ implement #7: Add a dark mode toggle' }]);
  });

  // An issue's words past 4,000 characters were dropped with nothing said: the worker built half a spec as the whole.
  it('files a long issue with how much of it is shown and where the rest is, cut on a line and never inside an emoji', async () => {
    const description = `${'a requirement on its own line\n'.repeat(133)}${'x'.repeat(8)}😀 and the last requirement`;
    const l = linearOf({ issues: [{ id: 'i9', identifier: 'ENG-99', title: 'Long', description, comments: { nodes: [] } }] });
    const filed: string[] = [];
    const looks = takeLinear({ key: () => 'lin_api_k', team: () => Promise.resolve('ENG'), file: () => (line) => Promise.resolve((filed.push(line), '→ implement #9')), dial: l.dial, everyMs: 3_600_000 });
    await looks.tick();
    looks.stop();
    const shown = filed[0]?.split('\n\n')[1] ?? '';
    expect(shown.split('\n').at(-1)).toBe(`[3930 of ${String(description.length)} characters shown; the rest is on ${linearRef('ENG-99')}]`);
    expect([shown.length <= 4000, description.startsWith(shown.split('\n[')[0] ?? 'no'), filed[0]?.endsWith(linearRef('ENG-99'))]).toEqual([true, true, true]);
  });

  it('closes the issue through its PR: the body says the Fixes line its filing carries', () => {
    const h = recordedHarness();
    const brief = `Add a dark mode toggle\n\n${linearRef('ENG-12')}`;
    if (!h.store.ensureTask('7', brief, 'implement').ok) throw new Error('no task row');
    h.bus.emit({ type: 'task.created', taskId: '7', brief, compiled: null, closes: 'Fixes ENG-12' });
    expect(proofBody(h.store, { id: '7', brief, summary: 'Added it.' }).startsWith('Fixes ENG-12')).toBe(true);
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
