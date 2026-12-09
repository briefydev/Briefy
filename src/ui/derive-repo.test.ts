// `/repo <name>` and `/repo add <path>` are the client's own lines (M17 17.1): the attachment is the client's, so
// only the client can move it. `/repo` alone is still the daemon's — the checkout's state.
import { describe, expect, it } from 'vitest';
import { routeLine, type LineContext } from './derive.js';
import { emptyCockpit } from './cockpit-tree.js';

const ctx: LineContext = { question: null, attached: null, busy: false, fronts: null, selected: null, rows: [], answering: null, choice: 0, cardHidden: null, cockpit: emptyCockpit, diffPin: 'auto' };

describe('routeLine: /repo', () => {
  it('routes a named repo and an added path to the client, and the bare command to the daemon', () => {
    expect(routeLine('/repo p-limit', ctx)).toEqual({ go: 'repo', id: 'p-limit' });
    expect(routeLine('/repo add ~/code/other', ctx)).toEqual({ go: 'repo', id: 'add ~/code/other' });
    expect(routeLine('/repo', ctx).go).toBe('turn');
    expect(routeLine('/repo   ', ctx).go).toBe('turn');
  });
  // §P4, E7: leaving writes the config, reads every repo's tasks and touches briefy's own home, none of which a
  // client has — and it has to reach the relay and the phone, which have no client to intercept it.
  it('sends archive and remove to the daemon, and is not fooled by a repo whose name starts with one', () => {
    expect(routeLine('/repo archive f2', ctx).go).toBe('turn');
    expect(routeLine('/repo remove f2', ctx).go).toBe('turn');
    expect(routeLine('/repo archive', ctx).go).toBe('turn');
    expect(routeLine('/repo archive-tool', ctx)).toEqual({ go: 'repo', id: 'archive-tool' });
    expect(routeLine('/repo removals', ctx)).toEqual({ go: 'repo', id: 'removals' });
  });
  it('is not eaten by an open card or a busy turn — moving repos is never queued behind a model', () => {
    const busy: LineContext = { ...ctx, busy: true };
    expect(routeLine('/repo p-limit', busy).go).toBe('repo');
  });
});
