// `/theme` goes through the daemon's live config and the bus (M17 17.0, R29): what a client reads back from
// `status` is what the command wrote, the event that repaints every open client is emitted in the same call, and
// a boot that must not touch a developer's file (`preferred` given) still answers.
import { describe, expect, it } from 'vitest';
import { bootFront } from './boot.js';
import { NO_AUTH } from '../evals/scripted.js';

describe('/theme', () => {
  it('reports the default, changes it through the live config, emits theme.changed, and refuses an unknown word', async () => {
    const r = await bootFront({ cwd: '/tmp', db: ':memory:', preferred: null, auth: NO_AUTH });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const said = async (input: string): Promise<string> => {
      const turn = await r.value.front.run(input);
      return turn.ok ? turn.value.text : turn.error;
    };
    const themes: string[] = [];
    r.value.bus.subscribe((e) => {
      // No agent is open, so none keeps its old colours and the event says nothing of them (row 90).
      if (e.type === 'theme.changed') themes.push(e.kept === undefined ? e.theme : `${e.theme} kept ${String(e.kept)}`);
    });
    expect(r.value.theme()).toBe('clay');
    expect(await said('/theme')).toBe('theme clay · clay · paper');
    expect(await said('/theme paper')).toBe('theme paper');
    // The daemon's own live value moved — `status` reads this, so it cannot disagree with the write.
    expect(r.value.theme()).toBe('paper');
    expect(themes).toEqual(['paper']);
    expect(await said('/theme')).toBe('theme paper · clay · paper');
    // A word that is no theme is a sentence to the router; the handler refuses it for a door that runs the line as it is.
    expect(await r.value.front.settings.line('/theme amber')).toEqual({ ok: true, value: 'no such theme: amber · clay · paper' });
    expect(themes).toEqual(['paper']);
    await r.value.stop();
  });
});
