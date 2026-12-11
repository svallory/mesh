---
title: "0072. Mesh 1.0 is the Hyper port gate: the spec's v0 on SQLite, the 126-case suite"
description: "Decision record 0072: what Mesh 1.0 is, which contract the port follows, what the gate covers, and what leaves the 1.0 line (SQL translation, atomic updates, the extension host, Postgres, tracing, on:load). Status: Accepted. Amended 2026-10-11 (DOM-18, DOM-20, DOM-25, DOM-28, RDM-01), 2026-10-14 (RDM-02), 2026-11-14 (the gate stays in Mesh's repository when the application is copied out; lead, reviewed by the operator on 2026-12-11) and 2026-12-11 (operator: the full application is the gate only while the dialect is being designed; tests written for Mesh replace it once the language and API are stable)."
---

# 0072. Mesh 1.0 is the Hyper port gate: the spec's v0 on SQLite, the 126-case suite

> **Amendment, 2026-12-11 (operator; ruling D59). Why the gate is a full application, and when it stops being the gate.** The operator, in their own words: "The reason we are using a full app as a gate is because we are still in the design phase of the Mesh dialect and DX/AX (Dev/Agent Experience) is really important. Certain things only show up when looking at a full app. Once the Mesh language/API is settled and stable, the 'app spec'-as-gate doesn't make much sense anymore and we are better off writing the specific unit/integration/e2e/golden tests tailored to Mesh." So the Hyper port is the 1.0 gate because the Mesh dialect and its DX/AX (developer and agent experience) are still being designed, and certain problems only show up in a full application. The gate is transitional: once the language and API are settled and stable, it is replaced by unit, integration, end-to-end and golden tests written for Mesh. A golden test compares a generated output with a reviewed copy kept in the repository. The amendment of 2026-11-14 below stands while the application is the gate: the gate copy stays in Mesh's repository and `bun run verify` runs it.

> **Amendment, 2026-11-16.** Named reusable checks, listed in the extension-host row below as after 1.0 (M11), are built before 1.0 as Mesh's core `checks` section ([ADR-0082](./0082-named-checks-and-mixins.md), amended 2026-11-16). Only the extension host itself stays after 1.0.

> **Amendment, 2026-10-11 (DOM-18, DOM-20, DOM-25, DOM-28, RDM-01).** M6 builds domain events and the outbox ([ADR-0079](./0079-commands-events-and-the-outbox.md)), and HA drops its hand-written event table and keeps `@meshfw/jsonrpc` with a hand-written method table ([ADR-0077](./0077-surfaces-and-file-kinds.md)). The `after-commit` step is no longer planned for after 1.0: it is dropped. Surfaces generate the method table after 1.0. One transport, JSON-RPC over a Unix socket (`@meshfw/jsonrpc`), is therefore built before the gate. Named reusable checks leave the extension-host row below: they are core, an entity-level `checks` section ([ADR-0082](./0082-named-checks-and-mixins.md), DOM-28). The gate's rule of construct growth has two halves (RDM-01): no new construct is added before the port unless the port needs it, and as many planned constructs as possible are added before 1.0.

> **Amendment, 2026-10-14 (RDM-02).** The action item "Pin the suite's source for `verify`" is settled, and not by a pinned checkout: the specification repository is internal and will be deleted, so the gate lives in Mesh's repository. `examples/hyper/conformance/` holds copies of the suite's harness, its schema module and the cases the port passes, taken from the specification at commit `ccc00f9`. The copies are the gate and are never synced back; each pull request that makes a case pass copies it in. `bun run conformance` runs them as a step of `bun run verify`, and the step never skips.

> **Amendment, 2026-11-17 (`lock` is built).** Decision item 4 below moves `lock` after 1.0 with the rest of revision 4 the port does not need. The run of 2026-11-17 (ruling D28) put it in scope, and it is built: [ADR-0100](./0100-the-lock-step.md). Hyper's identity and execution entities use it. `relate` stays after 1.0. The list in item 4 is kept as written.
>
> **Amendment, 2026-11-17 (`relate` is built).** The same run built `relate` too ([ADR-0100](./0100-the-lock-step.md#amendment-2026-11-17-the-relate-step)). No example adopts it.

> **Amendment, 2026-11-14 (where the gate runs once the application moves out; lead, reviewed by the operator on 2026-12-11).** Decision item 1 ends: "After that it moves to its own repository." No text says where the gate runs after that move, and the amendment of 2026-10-14 above requires a `bun run verify` step that never skips. The lead ruled on 2026-11-14, while the operator was away: **the gate stays in Mesh's repository.** `examples/hyper` (the port and the conformance copies) remains and `bun run verify` keeps running it. The application may be copied out to its own repository; the gate copy stays. The reason: the amendment of 2026-10-14 is the later ruling, and a gate in a second repository cannot be a `verify` step that never skips, since `verify` runs over this repository's workspace, which CI installs from a frozen lockfile. Two alternatives were set aside: keeping here only the conformance cases and a minimal pinned port, and retiring the gate with the move so that it runs in the application's repository. This is the lead's ruling, not the operator's. The operator reviewed it on 2026-12-11 and kept it for as long as the application is the gate (amendment of 2026-12-11 above). The sentence in Decision item 1 is kept as written.

## Status

Accepted. Supersedes [ADR-0019](./0019-v1-scope.md) in part (the v1 line). Amends [ADR-0010](./0010-one-expression-tree-two-evaluators.md), [ADR-0017](./0017-atomic-by-default-and-classification.md), [ADR-0020](./0020-extension-contributions-through-declared-points.md), [ADR-0021](./0021-composed-contracts-module.md), [ADR-0022](./0022-policies-simple-tier-as-extension.md), [ADR-0029](./0029-tracing-opentelemetry-api.md), [ADR-0052](./0052-actions-auto-and-on-load.md), [ADR-0054](./0054-write-strategy-is-inferred.md), [ADR-0055](./0055-policies-are-core.md), [ADR-0062](./0062-direct-dependencies-zod-drizzle-opentelemetry.md) and [ADR-0063](./0063-user-docs-first-and-the-hold.md).

## Date

2026-10-10

## Deciders

operator (Saulo Vallory), accepting [roadmap revision 5](../roadmap/roadmap.md) on 2026-10-10 at 09:05: decisions D1, D2, D3, D8, D9 and D12 with their recommended options, and two answers (the Hyper application lives in `examples/hyper` until it works; the port follows the spec and nothing else).

This record merges six decisions of the draft because they are one cut: what Mesh 1.0 is, and so what is not on the way to it.

## Context

On 2026-10-07 the operator ruled (MX decision 185) that Mesh 1.0 is done when the Hyper engine can be ported to Mesh. [ADR-0019](./0019-v1-scope.md) predates that ruling: it ranks work by what a framework should have and ends v1 at M9, migrations and Postgres.

The [Hyper gap analysis](../research/hyper-port-gap-analysis.md) ranks every Mesh feature by one question: does the port need it? Hyper's engine has two contracts. The specification repository holds v0 (`PROTOCOL.md` and a 126-case black-box conformance suite on its `feat/protocol-phases` branch): newline-delimited JSON-RPC over a Unix socket, SQLite. The engine's own v2 replaced it with AshTypescript RPC over HTTP and Postgres, and does not pass the suite. The operator's ruling names the specification. Choosing SQLite reverses, for the port only, the operator's earlier move of Hyper from SQLite to Postgres (embedded Postgres in local mode, "one data layer everywhere"); the specification pins SQLite and the single-writer hypothesis is tested by the suite.

## Decision

1. **The gate (D1, D2, D8).** Mesh 1.0 is done when Hyper built on Mesh passes the spec's 126 conformance cases (`conformance/01..10-*.test.ts` on the `feat/protocol-phases` branch of the Hyper specification repository (`svallory/hyper-engine-spec`, commit `ccc00f9`)), run as `ENGINE_CMD="bun <the port>/main.ts" bun test conformance`, with no case skipped.
   - The port follows the spec's v0 and nothing else; the engine's own TypeScript implementation is not a source.
   - It runs on SQLite, with one writer. Postgres comes after 1.0.
   - The gate covers the spec's twelve entities. Run, Attempt, Invocation, Machine, SessionReference and workspace export and import are ported after the gate.
   - The Hyper application lives in this repository as `examples/hyper` until it works, and the gate runs in `bun run verify`. After that it moves to its own repository.
2. **What leaves the 1.0 line.**

   | Item | Was | Now | Decision |
   |:--|:--|:--|:--|
   | The SQL evaluator, `translate-or-error` on filters, sorts and policies, SQL for rollups | M4, M7 | after 1.0 (M10). Expressions run in memory; a declared `filter` or `sort` on a read is a build or run-time error until then, never an in-memory scan | D3 |
   | Atomic one-statement updates | M5 | after 1.0 (M10). Every update reads the row first, locked, and then writes | D3 |
   | Record-reading read policies folded into the query | M8 | after 1.0 (M10). Until then such a policy is a loud error. A policy that reads only the actor still becomes a bound value in the query | D3 |
   | The extension host: composed contracts, named phases, cross-extension write conflicts, attribute-type contributions, loading, named reusable checks | M6 | after 1.0 (M11). The seams of [ADR-0075](./0075-seams-use-the-extension-hosts-names.md) come first | D9 |
   | Postgres, `mesh migrate`, the destructive-change refusal | M9 | after 1.0 | D2 |
   | Tracing (eight OpenTelemetry spans per action) and the `@opentelemetry/api` dependency | M5 | after 1.0 | D12 |
   | `on:load` | M7 | after 1.0. A relationship load uses the auto read | D12 |

   Everything else in revision 4 that the port does not need (bulk actions, `lock`, `relate`, `after-commit`, `can` beyond `ForbiddenError.breakdown`, keyset pagination, `sum`, `avg` and `min` rollups) moves after 1.0 with them; the roadmap's section 6 lists each with the evidence.
3. **The user docs do not change because of this cut.** They describe the target Mesh, and the roadmap gives the timing ([ADR-0063](./0063-user-docs-first-and-the-hold.md)). Everything in the table above stays documented; until it ships, a construct that is documented but not built fails with the not-implemented error naming its milestone ([ADR-0018](./0018-not-implemented-is-a-build-error.md)). The new constructs of revision 5 are documented in [Entities](../../docs/entities.md), [Using your domain](../../docs/using-your-domain.md) and [Configuration](../../docs/configuration.md).

## Options considered

1. **The port as the gate, on the spec's v0 (chosen).** The gate is a black-box suite that runs under Bun as it stands, it pins SQLite, and it is what the operator's ruling names.
2. **The engine's v2 as the gate.** Keeps all 18 entities and the current clients, but the gate is about 380 ExUnit tests that cannot drive a Bun program and would be ported by hand. The engine's own notes say the v0 wire "no longer binds". Rejected.
3. **v2's envelope with v0's behaviour.** Keeps clients and passes neither suite. Rejected.
4. **Postgres inside the gate** (D2 option b), **SQL translation kept whole** (D3 option b), **spans kept** (D12 option b), **a minimal named-check point kept** (D9 option b). Each adds scope to the gate for an advantage Hyper does not use; each is available as the first item after 1.0.

## Trade-off analysis

The gate is narrower than revision 4's v1: the two-evaluator promise of [ADR-0010](./0010-one-expression-tree-two-evaluators.md) is half delivered at 1.0, the atomic half of Ruling 3 is a later optimisation, and hosted mode (several engines on one Postgres, which an advisory lock exists to make correct in the Elixir engine) cannot be tested on SQLite. The port's own run of the suite's lease and race cases (groups 05, 07 and 10) tests the single-writer hypothesis. In exchange the critical path is six milestones after M2 (M3 to M8), where revision 4's v1 had seven (M3 to M9), and the largest single saving is the SQL evaluator.

[ADR-0054](./0054-write-strategy-is-inferred.md)'s inference stays as design: `mesh explain` prints "read-then-write" for every update, which is true at 1.0.

## Consequences

- The roadmap is rewritten as revision 5. Its order is M3, M4, M7, M5, then M6 and M8 in parallel, then the gate.
- Several records are amended; each carries a note at the top.
- The "no silent fallback" principle holds: a construct that needs M10 fails loudly and names it.
- `examples/hyper` is a Mesh-team deliverable; its plugin hook, events and error shapes follow v0 ([ADR-0073](./0073-plugins-follow-the-specs-single-hook.md)).
- How `verify` obtains the suite (a pinned checkout of the spec's `feat/protocol-phases` branch, or a vendored copy) is settled by the task that adds `examples/hyper`.

## Action items

- [ ] Rewrite the roadmap as revision 5 (this pull request).
- [ ] Scope M3 from revision 5.
- [x] Pin the suite's source for `verify` (amendment of 2026-10-14).
