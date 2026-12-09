// What a repo is built with, as its scan files it (row 52, item 5): the heads `scan.ts` writes its package facts
// under, and the one reader of them. A lesson about a tool is kept for every repo and handed only where the repo's
// own scan records that tool, so the reader is held to the writer's words here rather than spelling them twice (R7).
export const DEPENDENCIES = 'dependencies: ';
export const DEV_TOOLING = 'dev tooling: ';
export const NPM_SCRIPTS = 'npm scripts: ';

/** The `(+N)` a long dependency list ends on: a count, never a name. */
const MORE = /(?<!\s)\s*\(\+\d+\)$/u;
/** The first word of each command a scripts fact quotes: `test=\`vitest run\`` runs vitest. */
const RUNS = /=`([^`\s]+)/gu;

const names = (list: string): readonly string[] =>
  list
    .replace(MORE, '')
    .split(',')
    .map((n) => n.trim().toLowerCase())
    .filter((n) => n !== '');

/** One fact's tools: the names a dependency list gives, or npm and what each of its scripts runs. A name the scan's
 *  160-character cut split stays as written and simply matches nothing. */
const toolsIn = (fact: string): readonly string[] => {
  if (fact.startsWith(DEPENDENCIES)) return names(fact.slice(DEPENDENCIES.length));
  if (fact.startsWith(DEV_TOOLING)) return names(fact.slice(DEV_TOOLING.length));
  if (!fact.startsWith(NPM_SCRIPTS)) return [];
  return ['npm', ...[...fact.matchAll(RUNS)].map((m) => (m[1] ?? '').toLowerCase())];
};

/** Every tool a repo's scan facts record: its dependencies, its dev tooling, and npm with what its scripts run. */
export const toolsOf = (facts: readonly string[]): ReadonlySet<string> => new Set(facts.flatMap(toolsIn));
