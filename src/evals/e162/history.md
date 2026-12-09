E162 history banks

`bun src/evals/e162/mine.ts --outside` clones the public Zod, Hono and Valibot
repositories in that order into temporary folders. It writes up to 40 validated
tasks to `src/evals/sets/e162o.jsonl`, leaving `e162h.jsonl` alone. Without
`--since`, outside mining considers the complete available history. `--jobs`
controls concurrent validations; `--max` can lower the total. `--outside --repo
<https-url>` selects one public repository (`file:` URLs support local fixtures).
Invalid counts and incompatible options are refused before writing a bank.

Each outside task carries `repository`, the original source URL, `sha`, the full
commit, and `validation`, measured command output for the failing parent oracle
and two passing commit oracles. Its input is the commit message, its fixture is
the parent tree without Git history, and the changed test contents are hidden until
the oracle runs. Commits without a failing assertion before the change, passing
tests at the change, or usable setup are dropped with their diagnostics. A bank
with no kept commits prints an explicit no-tasks message.
The miner also drops original messages or measured records that match this
repository's staged-content rule, reporting `R18 content restriction`. It reads
that rule from the commit hook rather than rewriting messages or filtering the
finished bank by hand. Concurrent validation results are retained in Git-history
order, so a faster later candidate cannot displace an earlier passing candidate
at the cap.

Outside snapshots install their own dependencies with their declared npm, pnpm
or Yarn package manager and lockfile. Other package managers are reported as
unsupported. They run the root package.json `test` script using Vitest, falling
back to the nearest package script when the root has none, passing only the oracle
files and `--run`. This keeps root workspace project paths relative to the root.
Corepack shims are installed inside each snapshot so package scripts can invoke
their package manager recursively without requiring global shims.
Neither the Briefy install nor its Vitest configuration is copied into them.
Configuration is pinned within the snapshot; repositories using Vitest defaults
receive an empty local config so Vitest cannot discover a parent checkout's config.
`BENCH_BANK=outside` selects this bank in the existing E162 runner; replay clones
the recorded URL automatically. The existing `BENCH_BANK=history` and
`BRIEFY_HISTORY_REPO` path continue to use the Briefy history bank and install.

The worker's declared check is a smoke test selected deterministically from
existing parent-tree source tests, independently of the oracle file list. If
the parent has no source tests, its declaration has no test check; it never
points at a future oracle file. Workers may run relevant existing tests or write
their own through the repository's package script. Rules and declarations do not
use oracle metadata or expose future oracle paths. `BENCH_LOOP` is refused since the lean loop was removed;
samples hash the actual fixture's checks,
rather than using the Briefy typecheck-and-near declaration identity.

Result files keep initial worker completion (`verified`), final review state, same-session corrections, child fixes, and hidden check results separately. `compare.ts` excludes unavailable grades and model routes from pass and false-done rates, while retaining their observed cost. Missing observations in older files stay unknown. A saved zero from an unavailable run is not known zero usage.

The pinned Vue pilot

`BENCH_BANK=outside BENCH_OUTSIDE_SET=src/evals/sets/e162o-vue.jsonl` selects
the five Vue records from SWE-bench Multilingual. This manifest holds only
instance ids, explicit base commits, dataset/harness revisions and record hashes.
The original problem statement is read from the protected local record. The
`sha` fixing-commit path above is not used for these rows.

Set `BRIEFY_OUTSIDE_ROOT` to the prepared local store. Its layout is:

- `data/records/<instance>.json`: original dataset rows, never worker input.
- `sources/vue.git`: the five shallow base revisions; `sources/SWE-bench-<revision>`
  holds the pinned harness definitions and grading rules.
- `bases/<instance>`: base sources with their own pinned pnpm install.
- `cache`: Corepack, npm and pnpm caches for those installs.
- `work`: sanitized worker repositories and private comparison homes.
- `grading`: temporary grading copies, removed after each verdict.
- `proof`: complete diagnostics and the no-model validation results.

Install with the base's declared pnpm version, its frozen lockfile, scripts off,
and `--shamefully-hoist`. The existing bench copies root installs into worker
checkouts; the public hoist lets Vue's package-local imports use that same copy.
No source package manifest or lockfile is changed. A new snapshot is refused if
the local store plus the estimated copy would exceed 10 GB.

`scripts/outside-proof.mts` is an explicit owner-run validation, not a normal
benchmark run. It is the only program that reads the gold patch. It grades the
untouched base and the base plus that patch, writing `proof/results.json`.
Do not run it or a comparison without the owner's task-specific authorization.

Grading is `swe-bench-multilingual-local-vue-v1`, not the official container
protocol. On the preparation machine Docker's daemon was unavailable. The local
grader replays the submitted diff at the explicit base, restores the benchmark's
test files, applies its protected test patch, and runs exactly the required named
tests through Vue's installed Vitest in Briefy's check jail. Every required test
must pass; missing tests or unavailable setup are separate from failed tests.
Rows retain the pins, submitted diff hash, protocol and complete diagnostic path.
Unavailable rows are excluded from success and false-completion denominators.

The worker fixture has fresh Git history, no remote and no answer/test patches.
The proposed worker protection uses the plain CLI's named workspace profile and
Briefy's existing external never-path rules, including the result directory.
Its regression test (`outside.test.ts`, "keeps grading data unreadable using each
arm's existing sandbox") passes with codex-cli 0.166.0 on 19 November 2026: the
grading data is refused and the base file stays readable in both sandboxes. The
deny list goes to the CLI as one table value; a path written as a dotted `-c` key
is refused by the CLI as not absolute. The local comparison script still refuses
to start until a passing worker-isolation receipt names the checkout's exact
revision. No model run has used this protection yet.

All five base/gold checks passed the intended contrast on 18 November 2026.
That proves the local grading fixtures, not worker isolation, end-to-end model
completion, official benchmark equivalence, or a general quality advantage.
