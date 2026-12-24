// Every wall-clock time the surface draws is the viewer's own, never UTC (the owner, 2026-09-14: a screenshot
// taken at 04:39 IST with worker lines stamped 23:08 — five and a half hours behind, exactly the zone's offset).
// The zone is pinned here and a known instant is rendered through the real renderers, so the assertion is the
// wall time a person in that zone reads, not whatever the machine running the test happens to be set to. The
// worker pane draws no clock at all since the ratified spec (W4); what keeps an absolute time — the memory
// dialog, `/why`, a grant, a replaced rule — keeps it local.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStamped } from './events.js';
import { localClock, localDate, localMinute } from './time.js';
import { grantState, NO_DATE } from '../memory/grants.js';
import { keptAs } from '../memory/rules.js';
import { screenFromEvent } from '../ui/screens/from-events.js';

/** 23:09:12 UTC on the 13th is 04:39:12 on the 14th in Kolkata (+05:30): the date moves as well as the clock. */
const AT = Date.UTC(2026, 8, 13, 23, 9, 12);
const ZONE = 'Asia/Kolkata';

describe('the wall clock, in the viewer\'s own zone', () => {
  const was = process.env['TZ'];
  beforeAll(() => {
    process.env['TZ'] = ZONE;
  });
  afterAll(() => {
    if (was === undefined) delete process.env['TZ'];
    else process.env['TZ'] = was;
  });

  it('formats the clock, the date and the minute locally', () => {
    expect(localClock(AT)).toBe('04:39:12');
    expect(localDate(AT)).toBe('2026-09-14');
    expect(localMinute(AT)).toBe('2026-09-14 04:39');
  });

  it('dates a grant, a replaced rule and a memory\'s birth locally', () => {
    const grant = { id: 1, repo: '/r', tool: 'shell', target: 'npm test', createdAt: AT - 1, expiresAt: AT, used: 0, lastUsedAt: null, revokedAt: null, source: 'w-3' };
    expect(grantState(grant, AT - 1)).toBe('until 2026-09-14');
    expect(grantState({ ...grant, expiresAt: NO_DATE }, AT)).toBe('until its work lands');
    expect(keptAs(4, [{ id: 3, text: 'never use --no-verify', at: AT }])).toContain('from 2026-09-14');
    const why = screenFromEvent(asStamped({ type: 'memory.why', id: 3, kind: 'rule', text: 'never use --no-verify', bornAt: AT, source: 'user', provenance: 'user', why: '', corrections: [], target: 'judge', targetDetail: '', fired: 0, lastFiredAt: null, overrides: 0, scope: null }, { seq: 1, at: AT }));
    expect(why?.kind === 'why' ? why.why.born.date : null).toBe('2026-09-14');
  });
});
