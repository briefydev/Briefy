// Copied wording across repositories is not independent compatible evidence for global reuse.
import { describe, expect, it } from 'vitest';
import { freshStore, recording } from '../harness/fixture.js';
import { emptyReport } from '../workers/report.js';
import { createCurator } from './curator.js';
import { landedTask } from './fixture.js';
import { lessonsFor } from './lesson.js';
import type { Store } from './store.js';

const VITE = 'when: vite build fails on a fresh install; cause: npm skipped the esbuild install script; fix: run npm approve-scripts esbuild, then npm rebuild esbuild; check: vite build exits 0';
const OWN = 'when: src/main.tsx mounts twice; cause: StrictMode runs effects twice in dev; fix: make the effect idempotent; check: one log line per load';
/** Names npm and no file, and is this app's alone: its e2e server, its port. */
const SERVER = 'when: npm test hangs; cause: this app’s e2e server still holds port 5173; fix: stop the e2e server first; check: npm test exits';

/** A repo as the scan leaves it: what its package.json depends on and what its scripts run (`scan.ts`). */
const scanned = (store: Store, repo: string, facts: readonly string[]): ReturnType<typeof createCurator> => {
  const curator = createCurator(store, recording().bus, repo);
  for (const text of facts) curator.propose({ text, kind: 'project', tags: ['scan'], source: 'scan', provenance: 'scan', confidence: 0.9 });
  return curator;
};

/** The tasks the lessons below are learnt in, landed: a lesson is handed on a verified outcome (`lesson.ts`). */
const landed = (store: Store): Store => {
  for (const id of ['1', '2']) landedTask(store, id);
  return store;
};

const ids = (store: Store, repo: string, line: string): readonly string[] => lessonsFor(store, { line, repo }).map((m) => m.text);

describe('a lesson about a tool', () => {
  it('keeps copied wording repo-local even when another matching stack repeats it', () => {
    const store = landed(freshStore());
    const a = scanned(store, '/a', ['dependencies: react, vite', 'npm scripts: build=`vite build`']);
    const b = scanned(store, '/b', ['dependencies: react-dom, vite (+2)', 'npm scripts: dev=`vite`']);
    scanned(store, '/c', ['dependencies: express', 'npm scripts: start=`node server.js`']);
    scanned(store, '/d', ['dependencies: vite', 'npm scripts: build=`vite build`']);
    a.ingest('1', emptyReport({ lessons: [VITE, OWN, SERVER] }));
    const rows = store.byKind('project');
    if (!rows.ok) throw rows.error;
    const kept = (text: string) => rows.value.find((m) => m.text === text);
    expect(kept(VITE)).toMatchObject({ repo: '/a' });
    expect(kept(VITE)?.tags).toEqual(expect.arrayContaining(['lib:npm', 'lib:vite']));
    // It names a file of this repo: about this repo's code, so it stays this repo's.
    expect(kept(OWN)).toMatchObject({ repo: '/a' });
    expect(ids(store, '/b', 'speed up the build')).toEqual([]);
    expect(ids(store, '/a', 'speed up the build')).toEqual([VITE]);
    // A second repo repeats it. Both local candidates remain available; no third repo inherits the claim.
    b.ingest('2', emptyReport({ lessons: [VITE] }));
    expect(ids(store, '/b', 'speed up the build')).toEqual([VITE]);
    expect(ids(store, '/d', 'speed up the build')).toEqual([]);
    const after = store.byKind('project');
    if (!after.ok) throw after.error;
    expect(after.value.filter((m) => m.text === VITE && m.repo === null)).toEqual([]);
    expect(ids(store, '/c', 'speed up the build')).toEqual([]);
    expect(ids(store, '/a', 'speed up the build').filter((t) => t === VITE)).toEqual([VITE]);
    expect(ids(store, '/d', 'tests hang')).not.toContain(SERVER);
  });

  it('stays this repo’s when the scan records none of what it names', () => {
    const store = landed(freshStore());
    const a = scanned(store, '/a', ['dependencies: express']);
    a.ingest('1', emptyReport({ lessons: [VITE] }));
    const rows = store.byKind('project', '/a');
    expect(rows.ok ? rows.value.filter((m) => m.text === VITE).map((m) => m.repo) : []).toEqual(['/a']);
  });
});
