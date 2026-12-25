// Every rule here is the mechanical form of plan.md §6 (R6–R9). Review covers the rest.
import regexp from 'eslint-plugin-regexp';
import tseslint from 'typescript-eslint';
import { restrictedImports } from './scripts/import-boundary.mts';

const AS_CONST = 'TSAsExpression[typeAnnotation.type="TSTypeReference"][typeAnnotation.typeName.name="const"]';
const BOOL_PARAM = '[typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]';

// T13: the program speaks node's API, which bun implements, and reaches for nothing of bun's own — neither the `bun`
// module (`bun:sqlite` stays db.ts's, below) nor the `Bun` global. `core/runtime.ts` says how to start another
// process of this program, over the sources or as the compiled binary. One file is let through, as db.ts is for
// SQLite: `workers/pty.ts`, Bun's own pseudo-terminal, where node has none (task row 128).
const bunApi = {
  selector: 'ImportDeclaration > Literal[value="bun"], ImportExpression > Literal[value="bun"], TSImportType > TSLiteralType > Literal[value="bun"], Identifier[name="Bun"]',
  message: "T13: no bun API in the sources — import nothing from 'bun' and reach for no `Bun.*`; ask core/runtime.ts.",
};

const restrictedSyntax = [
  {
    selector: `TSAsExpression:not(${AS_CONST})`,
    message: 'R9: `as` only in src/core/brand.ts and src/providers/* parsers; use `satisfies` or a parser.',
  },
  { selector: 'TSTypeAssertion', message: 'R9: no angle-bracket assertions.' },
  {
    selector: `:function > Identifier.params${BOOL_PARAM}, :function > AssignmentPattern.params > Identifier.left${BOOL_PARAM}`,
    message: 'R8: no boolean parameters; pass an options object with a named field.',
  },
  bunApi,
];

// 1.35: the runtime's SQLite is named once, in src/memory/db.ts. Read as the name itself, not as an import: a static
// import was all `no-restricted-imports` saw, and `import('node:sqlite')`, `process.getBuiltinModule('node:sqlite')`
// and `typeof import('node:sqlite')` each reach the driver without one (R20 pass 8). Any string spelled that way is
// a way in, so any string spelled that way is refused; one built from pieces is a choice, not a slip, and review's.
const SQLITE_NAME = '/^(node|bun):sqlite$/';
const sqliteNamed = {
  selector: `Literal[value=${SQLITE_NAME}], TemplateElement[value.cooked=${SQLITE_NAME}]`,
  message: "1.35: the runtime's SQLite is named once, in src/memory/db.ts - import Db/openDb from there.",
};

// A task moves through one door, `src/harness/task-row.ts`, so its state and the news of it are always one write.
const movesTask = {
  selector: "CallExpression[callee.property.name=/^updateTask/] > ObjectExpression > Property[key.name='state'], CallExpression[callee.property.name='writeRowEvent'] > ObjectExpression > Property[key.name='kind'][value.value='task']",
  message: 'a task moves through src/harness/task-row.ts - call moveTask, or board where there is nothing to say.',
};

// AGENTS.md "Tests and evals", rule 3: no millisecond assertion in a unit test. A stopwatch is a read of the clock that
// an earlier read, a variable, is subtracted from, or that is subtracted from a deadline; a `Date.now()` handed on as a
// message's time, or a duration back from it (`Date.now() - 60_000`, `Date.now() - MIN`), is a time, no stopwatch.
const clockRead = {
  selector: [
    'MemberExpression[object.name="performance"][property.name="now"]',
    'MemberExpression[object.name="process"][property.name="hrtime"]',
    'BinaryExpression[operator="-"][left.callee.object.name="Date"][left.callee.property.name="now"][right.type="Identifier"][right.name=/^[a-z]/]',
    'BinaryExpression[operator="-"][right.callee.object.name="Date"][right.callee.property.name="now"]',
  ].join(', '),
  message: 'Rule 3 (AGENTS.md "Tests and evals"): no millisecond assertion in a unit test - count calls, bytes, rows or reads (weighed() in src/harness/speed-fixture.ts).',
};

const zeroPid = {
  selector: [
    'LogicalExpression[operator="??"][left.type="MemberExpression"][left.property.name="pid"][right.value=0]',
    'CallExpression[callee.object.name="process"][callee.property.name="kill"]:not([arguments.1.value=0]) > LogicalExpression.arguments:first-child[operator="??"][right.value=0]',
    'CallExpression[callee.object.name="process"][callee.property.name="kill"]:not([arguments.1.value=0]) > UnaryExpression.arguments:first-child[operator="-"] > LogicalExpression.argument[operator="??"][right.value=0]',
  ].join(', '),
  message: 'S229: pid 0 signals the whole process group; wait for a real pid before signalling.',
};

const testSignal = {
  selector: 'CallExpression[callee.object.name="process"][callee.property.name="kill"], CallExpression[callee.object.name="process"][callee.property.value="kill"]',
  message: 'S229, S247: tests must signal through signalPid in workers/jail-fixture.ts, which refuses invalid pids.',
};

/** The rules that read syntax alone: `src/` and `scripts/` share them. The type-aware set stays the product's — the
 *  `.mjs` drivers are not TypeScript at all, and `tsc` already holds the `.mts` ones to strict. */
const portableRules = {
  'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
  complexity: ['error', 10],
  'max-depth': ['error', 3],
  'max-params': ['error', 4],
  'no-warning-comments': ['error', { terms: ['todo', 'fixme', 'hack'], location: 'anywhere' }],
  'no-empty': ['error', { allowEmptyCatch: false }],
  eqeqeq: ['error', 'always'],
  'no-var': 'error',
  'prefer-const': 'error',
};

export default tseslint.config(
  // `.*/**`: the dot-folders, as `.gitignore` has them; none holds code. The lane worktrees live in one under the main
  // checkout, and linted from there the program walked all 94 of them and ran out of memory (2026-10-13).
  { ignores: ['dist/**', 'node_modules/**', 'docs/**', 'coverage/**', 'vendor-ref/**', '.*/**'] },
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      ...portableRules,
      'no-console': 'error',
      'no-restricted-syntax': ['error', ...restrictedSyntax, sqliteNamed],
      '@typescript-eslint/no-magic-numbers': [
        'error',
        { ignore: [0, 1, -1], ignoreArrayIndexes: true, enforceConst: true, ignoreNumericLiteralTypes: true, ignoreTypeIndexes: true },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true }],
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/explicit-module-boundary-types': 'error',
    },
  },
  {
    files: ['src/workers/**/*.ts'],
    ignores: ['**/*.test.ts'],
    plugins: { layers: { rules: { 'no-restricted-imports': restrictedImports(import.meta.dirname) } } },
    rules: { 'layers/no-restricted-imports': 'error' },
  },
  {
    // 1.35 step 1: the one file allowed to name the runtime's SQLite, and the declaration of Bun's that it reads.
    files: ['src/memory/db.ts', 'src/memory/bun-sqlite.d.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax] },
  },
  {
    // Task row 128: the one file allowed to reach for Bun's own pseudo-terminal, and the declaration it reads.
    files: ['src/workers/pty.ts', 'src/workers/bun-terminal.d.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax.filter((r) => r !== bunApi), sqliteNamed] },
  },
  {
    // Bun's own parsers, where node has none: the files allowed to reach for them, and the declarations they read.
    files: ['src/workers/front-matter.ts', 'src/workers/bun-yaml.d.ts', 'src/workers/check-loads.ts', 'src/workers/bun-transpiler.d.ts', 'src/workers/check-aliases.ts', 'src/workers/jsonc.ts', 'src/workers/bun-jsonc.d.ts', 'src/workers/version-asked.ts', 'src/workers/bun-semver.d.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax.filter((r) => r !== bunApi), sqliteNamed] },
  },
  {
    files: ['src/harness/**/*.ts'],
    ignores: ['src/harness/task-row.ts', '**/*.test.ts', 'src/harness/*fixture*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax, sqliteNamed, movesTask] },
  },
  {
    // The scripts are drivers a person runs by hand, so they print and wait on literal timeouts — `no-console` and the
    // magic-number rule are not theirs. The boundary is: a script that opened the store itself would reach the driver
    // past `src/memory/db.ts`, which is the one thing 1.35 made impossible.
    files: ['scripts/*.mjs', 'scripts/*.mts'],
    languageOptions: { parser: tseslint.parser },
    rules: { ...portableRules, 'no-restricted-syntax': ['error', sqliteNamed] },
  },
  {
    files: ['src/core/brand.ts', 'src/providers/**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax.slice(1), sqliteNamed] },
  },
  {
    // One 200 KB chat line held the daemon's loop for 89 s (2026-10-01): two quantifiers in one own-words regex
    // traded the same characters, so its cost grew with the square of the line. These two rules read every regex
    // in the product for that shape, and none is let through (task row 120: the 80 held in a per-file count were
    // rewritten, as a count let a new one in beside an old one fixed). Tests and evals run on their own fixed inputs.
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts', 'src/evals/**'],
    plugins: { regexp },
    rules: { 'regexp/no-super-linear-backtracking': 'error', 'regexp/no-super-linear-move': 'error' },
  },
  {
    // g53 B3 and B4: every test, and the fixture the speed tests weigh with. A clock read under a full suite's load
    // timed the machine, not the code (#858), so none comes back; speed is proven only in the scale eval (E171).
    files: ['**/*.test.ts', '**/*.test.tsx', 'src/evals/sets/**'],
    rules: { '@typescript-eslint/no-magic-numbers': 'off', 'max-lines': 'off', 'no-restricted-syntax': ['error', ...restrictedSyntax, sqliteNamed, clockRead, zeroPid, testSignal] },
  },
  {
    // The providers' tests keep the providers' `as` (R9): the block above names the whole list, and comes after theirs.
    files: ['src/providers/**/*.test.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax.slice(1), sqliteNamed, clockRead, zeroPid, testSignal] },
  },
  {
    files: ['src/**/*fixture*.ts'],
    ignores: ['src/workers/jail-fixture.ts', '**/*.test.ts', '**/*.test.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax, sqliteNamed, testSignal] },
  },
  {
    files: ['src/harness/speed-fixture.ts'],
    rules: { 'no-restricted-syntax': ['error', ...restrictedSyntax, sqliteNamed, clockRead, testSignal] },
  },
);
