// The preferences in force for a repo (task row 93): which rule wins, and where a rule said with no place holds. That a
// co-author rule refuses the commit carrying the line is the agents' own trailer, so its test is theirs (`workers/`).
import { describe, expect, it } from 'vitest';
import { bootHarness } from '../harness/fixture.js';
import { liftsIn, spendSaid } from '../harness/floors.js';
import { createCurator } from './curator.js';
import { preferencesFor, withDefaults } from './preferences.js';
import { holdSettings } from '../core/setting.js';

const API = '/r/api';
const SITE = '/r/site';

/** A store, and the curator of the `api` repo on it. */
const inApi = (): { readonly h: ReturnType<typeof bootHarness>; readonly api: ReturnType<typeof createCurator> } => {
  const h = bootHarness();
  return { h, api: createCurator(h.store, h.bus, API) };
};

const said = (text: string): { readonly text: string; readonly kind: 'rule'; readonly source: string } => ({ text, kind: 'rule', source: 'turn:t1' });

describe('the preferences in force for a repo (row 93)', () => {
  it('reads each kind off the rules the repo sees: its own before one held everywhere, then the newest', () => {
    const h = bootHarness();
    createCurator(h.store, h.bus).propose(said('always merge into dev'));
    createCurator(h.store, h.bus, API).propose(said('always merge into staging in this project'));
    createCurator(h.store, h.bus).propose(said('always squash merges'));
    expect(preferencesFor(h.store, API).into?.value).toBe('staging');
    expect(preferencesFor(h.store, SITE).into?.value).toBe('dev');
    expect(preferencesFor(h.store, SITE).way?.value).toBe('squash');
    expect(preferencesFor(h.store, SITE).coauthor).toBeNull();
  });

  it('keeps a rule said with no place in the project it is said in, once you say new rules apply there', () => {
    const { api } = inApi();
    expect(api.propose(said('new rules apply to this project')).ok).toBe(true);
    const here = api.propose(said('never push to main'));
    expect(here.ok && here.value.ack).toMatch(/^kept m\d+ for api: never push to main — /u);
    // A place the line names outranks the default.
    const everywhere = api.propose(said('never force push in every project'));
    expect(everywhere.ok && everywhere.value.ack).toMatch(/^kept m\d+ everywhere: never force push in every project — the judge refuses it/u);
    // An undo, an import and a second machine keep the place a row already had: only what you say is defaulted.
    const restored = api.propose({ text: 'never delete the cache', kind: 'rule', source: 'undo' });
    expect(restored.ok && restored.value.ack).toMatch(/^kept m\d+ everywhere: never delete the cache — /u);
  });

  it('reads the co-author line off a rule that turns it off', () => {
    const h = bootHarness();
    createCurator(h.store, h.bus).propose(said("don't co-author"));
    expect(preferencesFor(h.store, '').coauthor?.value).toBe('off');
  });
});

// The owner, 2026-10-08 (task row 97): "make \"this project\" by default and coauthor off by default" — and the dialog
// that said "already known" when a choice was taken back, because both lines were kept side by side.
describe('defaults, and a preference said again (row 97)', () => {
  const texts = (h: ReturnType<typeof bootHarness>, kind: string): readonly string[] => {
    const rows = h.store.byKind('rule');
    return (rows.ok ? rows.value : []).filter((m) => m.text.includes(kind)).map((m) => m.text);
  };

  it('keeps a rule said with no place in its project while no rule says otherwise', () => {
    const h = bootHarness();
    const kept = createCurator(h.store, h.bus, API).propose(said('never push to main'));
    expect(kept.ok && kept.value.ack).toMatch(/^kept m\d+ for api: never push to main — /u);
    expect(preferencesFor(h.store, API).fresh).toBeNull();
  });

  it('takes the older line’s place — the same line too — so a choice taken back is the one in force', () => {
    const h = bootHarness();
    const all = createCurator(h.store, h.bus);
    all.propose(said('new rules apply to this project'));
    all.propose(said('new rules apply to every project'));
    const back = all.propose(said('new rules apply to this project'));
    expect(back.ok && back.value.kept).toBe(true);
    expect(texts(h, 'new rules')).toEqual(['new rules apply to this project']);
    expect(preferencesFor(h.store, '').fresh?.value).toBe('here');
    all.propose(said('allow co-author lines'));
    all.propose(said('never add co-author lines'));
    expect(texts(h, 'co-author')).toEqual(['never add co-author lines']);
  });

  it('replaces only in the same place, and never the team’s line or one an import brought', () => {
    const h = bootHarness();
    const api = createCurator(h.store, h.bus, API);
    api.propose({ text: 'always use merge commits', kind: 'rule', source: '.briefy.json', provenance: 'user', here: true });
    api.propose(said('always squash merges in this project'));
    createCurator(h.store, h.bus).propose(said('always rebase merges in every project'));
    expect(texts(h, 'merge')).toEqual(['always use merge commits', 'always squash merges in this project', 'always rebase merges in every project']);
    expect(preferencesFor(h.store, SITE).way?.value).toBe('rebase');
  });

  it('reads a setting over a rule, this repo’s own over every project’s, and the team’s never over both', () => {
    const { h, api } = inApi();
    createCurator(h.store, h.bus).propose(said('always squash merges'));
    holdSettings({ '': { way: 'rebase', coauthor: 'on' }, [API]: { into: 'dev' } });
    try {
      expect(preferencesFor(h.store, API)).toMatchObject({ way: { value: 'rebase', id: 0, repo: null }, into: { value: 'dev', repo: API }, coauthor: { value: 'on' } });
      expect(preferencesFor(h.store, SITE)).toMatchObject({ into: null });
      api.propose({ text: 'never add co-author lines', kind: 'rule', source: '.briefy.json', provenance: 'user', here: true });
      expect([preferencesFor(h.store, API), preferencesFor(h.store, SITE)]).toMatchObject([{ coauthor: { value: 'off' } }, { coauthor: { value: 'on' } }]);
      const rows = h.store.byKind('rule', SITE);
      const site = rows.ok ? rows.value : [];
      expect(withDefaults(site, SITE).filter((m) => m.text.includes('co-author'))).toEqual([]);
      holdSettings({ '': { coauthor: 'off' } });
      expect(withDefaults(site, SITE).filter((m) => m.text.includes('co-author')).map((m) => m.id)).toEqual([0]);
    } finally {
      holdSettings({});
    }
  });

  it('holds a line the settings dialog keeps everywhere, unless its own words name a place', () => {
    const { h, api } = inApi();
    expect(api.propose({ text: 'never add co-author lines', kind: 'rule', source: 'settings' }).ok).toBe(true);
    expect(preferencesFor(h.store, SITE).coauthor?.value).toBe('off');
    expect(api.propose({ text: 'allow co-author lines in this project', kind: 'rule', source: 'settings' }).ok).toBe(true);
    expect([preferencesFor(h.store, API).coauthor?.value, preferencesFor(h.store, SITE).coauthor?.value]).toEqual(['on', 'off']);
  });

  it('hands the judge and the brief the co-author line off where no rule speaks of it, and none where the rule in force allows it', () => {
    const h = bootHarness();
    const rules = (repo?: string): readonly string[] => {
      const rows = h.store.byKind('rule', repo);
      return withDefaults(rows.ok ? rows.value : []).map((m) => `#${String(m.id)} ${m.text}`);
    };
    // Id 0 is Briefy's own: no row of yours.
    expect(rules()).toEqual(['#0 never add co-author lines']);
    createCurator(h.store, h.bus).propose(said('never add co-author lines in every project'));
    createCurator(h.store, h.bus, API).propose(said('allow co-author lines in this project'));
    expect(rules(API)).toEqual(['#2 allow co-author lines in this project']);
    expect(rules(SITE)).toEqual(['#1 never add co-author lines in every project']);
  });

  // The owner, 2026-10-15: a repo or team's no always wins. The curator keeps the team's line beside yours, and newest-first
  // let your later `allow` turn the team's `never` off.
  it('holds the team’s never over your newer allow, in that repo alone, and hands the judge and the brief only the never', () => {
    const { h, api } = inApi();
    api.propose({ text: 'never add co-author lines', kind: 'rule', source: '.briefy.json', provenance: 'user', here: true });
    expect(api.propose({ text: 'allow co-author lines in this project', kind: 'rule', source: 'settings' }).ok).toBe(true);
    createCurator(h.store, h.bus).propose(said('allow co-author lines in every project'));
    const held = preferencesFor(h.store, API).coauthor;
    expect([held?.value, held?.source]).toEqual(['off', '.briefy.json']);
    const rows = h.store.byKind('rule', API);
    expect(withDefaults(rows.ok ? rows.value : []).filter((m) => m.text.includes('co-author')).map((m) => m.text)).toEqual(['never add co-author lines']);
    expect(preferencesFor(h.store, SITE).coauthor?.value).toBe('on');
  });
});

// Task row 114: a setting is one row in its place, and your newest word on it holds — said again, too.
describe('every setting said again (row 114)', () => {
  const ruleTexts = (h: ReturnType<typeof bootHarness>, repo: string): readonly string[] => {
    const rows = h.store.byKind('rule', repo);
    return rows.ok ? rows.value.map((m) => m.text) : [];
  };

  it('keeps one worker limit and one spend ceiling, the one said last — "12" said again after "8" holds 12', () => {
    const { h, api } = inApi();
    // A saved row predating planned-work wording must still lift the floor and be replaced by the new words.
    expect(h.store.insertMemory({ text: 'spend up to $10 a goal', kind: 'rule', tags: [], source: 'turn:t0', repo: API, here: true }).ok).toBe(true);
    expect(spendSaid(liftsIn(h.store, API), 'goal')).toBe(10);
    for (const text of ['run at most 12 workers', 'run at most 8 workers', 'run at most 12 workers', 'spend up to $20 per planned work', 'spend up to $30 a goal', 'spend up to $20 per planned work']) expect(api.propose(said(text)).ok, text).toBe(true);
    expect(ruleTexts(h, API)).toEqual(['run at most 12 workers', 'spend up to $20 per planned work']);
    expect(spendSaid(liftsIn(h.store, API), 'goal')).toBe(20);
  });

  it('keeps a day’s ceiling and a goal’s as two settings, and a count said "here" as the same count', () => {
    const { h, api } = inApi();
    for (const text of ['run at most 12 workers', 'run at most 3 workers here', 'spend up to $5 a day', 'spend up to $10 per planned work']) api.propose(said(text));
    expect(ruleTexts(h, API)).toEqual(['run at most 3 workers here', 'spend up to $5 a day', 'spend up to $10 per planned work']);
    expect([spendSaid(liftsIn(h.store, API), 'goal'), spendSaid(liftsIn(h.store, API), 'day')]).toEqual([10, 5]);
  });

  it('reads a merge preference for its own project only', () => {
    const { h, api } = inApi();
    api.propose(said('always merge into dev in this project'));
    expect(preferencesFor(h.store, API).into?.value).toBe('dev');
    expect(preferencesFor(h.store, SITE).into).toBeNull();
    expect(preferencesFor(h.store, '').into).toBeNull();
  });
});
