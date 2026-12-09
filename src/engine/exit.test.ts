// `✕ exit` (the owner, 2026-10-05: "clicking on which user force quits entire briefy at once"): one press asks the daemon
// to stop and quits, and the parting line says nothing runs on. It stands on the sidebar's foot, and back on the strip's
// right where a folded sidebar has no room for its word (task row 70) — in view either way.
import { describe, expect, it } from 'vitest';
import { clickOn, mount, settle } from './drive-fixture.js';

const stopping = (): ReturnType<typeof mount> => mount({ answer: (method) => (method === 'daemon.stop' ? 'stopping' : null) });
/** One press on `✕ exit` where it is drawn, and the client gone: the daemon was asked to stop. */
const pressExit = async (m: ReturnType<typeof mount>): Promise<void> => {
  clickOn(m, '✕ exit');
  await m.app.done;
  expect(m.fake.calls).toContain('daemon.stop');
};

describe('✕ exit, clicked on the real screen', () => {
  it('is on the sidebar\'s foot, stops the daemon and quits in one press', async () => {
    const m = stopping();
    await settle();
    expect(m.frame().at(-1)).toContain('✕ exit');
    expect(m.frame()[0]).not.toContain('✕ exit');
    await pressExit(m);
    expect(m.app.parting()).toBe('briefy stopped');
  });

  it('comes back to the strip when the sidebar folds, and still quits in one press', async () => {
    const m = stopping();
    await settle();
    clickOn(m, '«');
    await settle();
    expect(m.frame()[0]).toContain('≡ settings');
    expect(m.frame()[0]).toContain('✕ exit');
    expect(m.frame().at(-1)).not.toContain('✕ exit');
    await pressExit(m);
  });
});
