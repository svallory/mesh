# Conformance cases

This folder holds copies of the Hyper engine specification's conformance suite: its harness, its protocol schemas and the cases this daemon passes. They are synced with the specification's `main` at commit `537f878` (`537f878f7ff016c2f319e6465fab133db9eee427`, 2026-12-12), which merged its pull request #7, plus one rename pending in its pull request #8 (below).

These copies are the gate for Mesh 1.0 (ruled on 2026-10-14). `bun run conformance` runs them against `main.ts`, and `bun run verify` runs that step on every pull request; it never skips. The specification lives at svallory/hyper-engine-spec and is kept: a change to a copied file is a change to the gate, so it is made in the specification too, in a pull request there, and the copies here stay byte for byte the specification's files except where the table below says "edited".

The bracketed references in the case names, such as `[PROTOCOL.md#transport]`, name sections of the specification's own documents, which are not copied.

## What is copied

| Here | Source path at `537f878` | Copy |
| --- | --- | --- |
| `harness/engine.ts` | `harness/engine.ts` | whole |
| `harness/rpc.ts` | `harness/rpc.ts` | whole |
| `harness/world.ts` | `harness/world.ts` | whole |
| `harness/validate.ts` | `harness/validate.ts` | whole |
| `schemas/protocol.ts` | `schemas/protocol.ts` | whole |
| `cases/_setup.ts` | `conformance/_setup.ts` | whole |
| `cases/01-bootstrap-transport.test.ts` | `conformance/01-bootstrap-transport.test.ts` | whole |
| `cases/02-permissions.test.ts` | `conformance/02-permissions.test.ts` | whole |
| `cases/03-tasks.test.ts` | `conformance/03-tasks.test.ts` | whole |
| `cases/04-dependencies-blocking.test.ts` | `conformance/04-dependencies-blocking.test.ts` | whole |
| `cases/05-claims.test.ts` | `conformance/05-claims.test.ts` | whole |
| `cases/06-review-completion.test.ts` | `conformance/06-review-completion.test.ts` | whole |
| `cases/07-idempotency-versions.test.ts` | `conformance/07-idempotency-versions.test.ts` | whole |
| `cases/08-events-subscriptions.test.ts` | `conformance/08-events-subscriptions.test.ts` | whole |
| `cases/09-scenarios.test.ts` | `conformance/09-scenarios.test.ts` | whole |
| `tsconfig.json` | `tsconfig.json` | edited |

The source's `conformance/` folder is `cases/` here, and `harness/` and `schemas/` keep their places beside it, so every relative import is the source's. A whole copy is the source file byte for byte: every case of groups 01 to 09 is here, 120 in all, and every one passes.

- Pending in the specification: `schemas/protocol.ts`, `harness/validate.ts` and `cases/08-events-subscriptions.test.ts` are whole copies of the specification's pull request #8 (branch `feat/events-stopped`), not of `537f878`. That pull request renames the notification an engine sends when it stops one subscription on its own from `events.ended` (merged in the specification's pull request #6) to `events.stopped`, with the same payload `{ subscriptionId, reason }` (operator ruling D80, 2026-12-12, amending D67; bead `mesh-4jey`). When it merges, the table's source commit becomes its merge commit and this item goes.
- `tsconfig.json` drops the `paths` entry for `@hyper/plugin-sdk`, which no copied file imports. `bun run typecheck` checks this folder with it (`tsc --noEmit -p conformance`), under the specification's own compiler options.

Until the event log (Mesh's M6) the files of groups 01 to 07 were edited copies that removed the cases reading the events a command returns or the event log, and the cases of command-id idempotency (`07.1`); groups 08 and 09 were not copied. The Hyper port on domain events (M6 PR 6) copied all nine files whole.

Not copied: the specification's prose; group 10 (`conformance/10-plugins.test.ts`) and `conformance/plugins/`, the plugins it loads, which wait for the plugin host, application code in `examples/hyper` that is not written yet ([ADR-0073](../../../apps/docs/docs/architecture/decisions/0073-plugins-follow-the-specs-single-hook.md)); `schemas/bundle.ts`, `schemas/build.ts` and `schemas/protocol.schema.json`, which build the protocol's JSON Schema bundle from `schemas/protocol.ts`; and `harness/harness.test.ts` and `harness/fixtures/`, the harness's own tests.

The harness imports `@sinclair/typebox`, which is a dev dependency of `examples/hyper` pinned to 0.34.52, the version the specification's lockfile resolved.

## Adding a case

A pull request that makes a case pass:

1. Copies the case from the source commit into the file of the same name under `cases/`, unedited. When that file is not here yet, it starts from the source file's header comment and imports, and keeps only the imports its cases use.
2. Copies any harness, schema or fixture file the case needs that is not here yet.
3. Adds the case's name to `cases.txt` as the run prints it, the describe block and the test joined by ` > `.
4. Updates the table and the lists above.

`bun run conformance` fails unless the cases under `cases/` are exactly the ones `cases.txt` lists and every one passes, so a copied case that is not listed fails the run too.
