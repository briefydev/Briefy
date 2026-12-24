# Worker source guide

Follow the repository [AGENTS.md](../../AGENTS.md) for development policy. This page maps the implementation;
it is not an integration diary, a build plan or a performance claim.

| Responsibility | Start here |
| --- | --- |
| Adapter contract and installed routes | [adapter.ts](adapter.ts), [index.ts](index.ts) |
| Worker leases and lifecycle | [pool.ts](pool.ts) |
| Isolated checkouts | [worktree.ts](worktree.ts) |
| Repository instructions supplied to workers | [rules-files.ts](rules-files.ts) |
| Worker reports | [report.ts](report.ts) |
| Native terminal execution | [pty-worker.ts](pty-worker.ts), [pty.ts](pty.ts), [hooks.ts](hooks.ts) |
| API and local model execution | [raw.ts](raw.ts) |
| Sandbox and network boundary | [sandbox-for.ts](sandbox-for.ts), [sandbox-move.ts](sandbox-move.ts), [jail.ts](jail.ts), [egress.ts](egress.ts) |
| Model/provider integration | [providers](../providers/) |
| Task orchestration and verification | [harness](../harness/) |

The neighboring test files describe each module's expected behavior. Inspect the current callers before
changing a shared contract. Installed CLI behavior and vendor terms need fresh verification for the change;
old check results and historical research do not establish current compatibility or authorization.

For product behavior, see [how Briefy works](../../docs/how-it-works.md) and
[own-call behavior](../../docs/own-call-rules.md). Token savings and latency require an equivalent measured
workload, including review, repairs, failed attempts and correctness; this guide asserts no benchmark result.
