// A site's search, found while nothing runs (2026-09-24, "beat Jev in every area"; WALT, ICLR 2026: what a site
// already offers — its search — is a tool). For a site the person has run goals on, Briefy opens it in a throwaway
// browser — a fresh profile, signed in to nothing, headless, deleted after — finds its search box by its role and
// name (no model), types one probe word, presses Enter and reads the address the site answers with. An address that
// carries the word is the site's search as a routine (`drive/routines.ts`): "search <host> for {1}", one navigate for
// the person's first real search there. Nothing is pressed but Enter in a search box, and never in the person's own
// browser: their history, their account and their logins are not touched.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Look } from '../drive/hands.js';
import type { PlanStep } from '../drive/plan.js';
import { siteOf } from '../drive/scope.js';
import type { Backend } from './backend.js';
import { createOwnChrome } from './backend-chrome.js';
import { openTab } from './execute.js';
import type { Ref } from './protocol.js';

/** The word typed: a real word, so the site answers with a results page, and one nobody's search would be. */
export const PROBE = 'briefy';
/** The caller the probe runs as, on a tab of its own (T42). */
const LEARN_CALLER = 'learn';

/** A search found: the goal it is kept under, where it started, its steps by their words, where it ended. */
export type Discovered = { readonly goal: string; readonly start: string; readonly steps: readonly PlanStep[]; readonly ended: string };

const FIELD_ROLES: ReadonlySet<string> = new Set(['combobox', 'textbox']);
/** A box named for searching, in the languages a site's search is most often named in: a guess the probe then proves
 *  or drops by the address the site answers with. */
const SEARCHING = /search|find|query|suche|buscar|rechercher|cerca|pesquisar|zoeken|検索|搜索/iu;

/** The page's search box: a searchbox, else a field named for searching — or null. */
export const searchBoxOf = (look: Look): Ref | null => look.kept.refs.find((r) => r.role === 'searchbox') ?? look.kept.refs.find((r) => FIELD_ROLES.has(r.role) && SEARCHING.test(r.name)) ?? null;

/** What the goal calls the site: its host, without www. */
export const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host.replace(/^www\./u, '');
  } catch {
    return origin;
  }
};

/** The site's search, probed on the backend given: the routine's source, or null — no box, no route, or an address
 *  that does not carry the word (a search that keeps its query out of its address is no one-navigate routine). */
export const discoverSearch = async (backend: Backend, origin: string): Promise<Discovered | null> => {
  const tab = await openTab(backend, origin, { caller: LEARN_CALLER });
  if (!tab.ok) return null;
  try {
    const look = await tab.value.look();
    const box = look.ok ? searchBoxOf(look.value) : null;
    if (box === null) return null;
    const ran = await tab.value.run([{ step: 'type', ref: box.ref, text: PROBE }, { step: 'key', text: 'Enter' }, { step: 'wait', signal: 'route' }]);
    const ended = tab.value.where();
    if (!ran.ok || ran.value.error !== '' || siteOf(ended) !== siteOf(origin) || !ended.toLowerCase().includes(PROBE)) return null;
    // The probe showed what the Enter does: the site answered with a search address, so the kept step only reads.
    return { goal: `search ${hostOf(origin)} for ${PROBE}`, start: origin, steps: [{ step: 'type', name: box.name, role: box.role, text: PROBE }, { step: 'key', text: 'Enter', does: 'reads' }, { step: 'wait', signal: 'route' }], ended };
  } finally {
    tab.value.close();
  }
};

/** A job on a throwaway browser: a fresh profile, headless, stopped and deleted after — whatever the job did. */
export const inThrowaway = async <T>(binary: () => Promise<string | null>, log: (line: string) => void, job: (backend: Backend) => Promise<T>): Promise<T> => {
  const profile = await mkdtemp(join(tmpdir(), 'briefy-learn-'));
  const own = createOwnChrome({ binary, profile, log });
  try {
    return await job({ ask: (call, o) => own.ask(call, { ...o, headless: true }), onFact: own.onFact });
  } finally {
    await own.stop();
    await rm(profile, { recursive: true, force: true });
  }
};
