---
title: "Action lifecycle"
description: "One action call from start to finish: the eight phases, `validate` then `do`, the inferred write strategy, and where policies run."
---

# Action lifecycle

Status: the phases are built (M5; [roadmap](../roadmap/roadmap.md)): cast, transaction, read under the lock, `validate`, `do`, write, the steps after the write, and action composition (calls to other entities, `Mesh.privileged`, `transaction`). Policies run since M8a: the pre-check, the policy checks inside the transaction, and a read's policies as a filter: one that reads only the caller gives the whole result or none, and one that reads the record is folded into the query as a condition on each row (M10).

::: callout info "What a generated action does"
The run-time library (`@meshfw/runtime`) exports `ActionContext` for the second argument ([ADR-0059](../decisions/0059-action-context.md)), with `MeshError`, `InvalidInputError`, `NotFoundError(entity, key)`, `ForbiddenError` and `FrameworkError`. The `actions` generator writes one function per action that casts its input, opens one transaction, reads the stored row under the lock, runs every `check` on the record before the input (all failures are collected into one `InvalidInputError`), applies the member inputs, runs the `do` steps (`set`, `when`, `load`, `run`), writes through the data layer, then runs the `run [after=:write]` steps. A function of the entity file calls the entity values it imports and `Mesh.privileged` beside using `self` and `input` (see [Composition](#composition) below). Before the transaction, the generated function runs every policy check that reads only `actor`, `context` and `input` (a denial there writes nothing and takes no lock); inside it, right after the locked read (or the new record of a create) and before `validate`, it runs the checks that read the record. A read runs its policies before the query, and a caller they do not admit gets no rows, never an error. `mesh explain <entity> <action>` prints the plan, with each covering policy and where each of its checks runs. This page describes the lifecycle in the entity syntax ([ADR-0067](../decisions/0067-members-imports-input-static-files.md)).
:::

This page follows one action call from the caller to the result. Related: [overview](../overview/architecture.md), [three rings](./three-rings.md), [build pipeline](./build-pipeline.md), [generated code and the guard](./generated-code-and-guard.md), [expressions](./expressions.md), [data layer](./data-layer.md).

## What an action call is

An action is one named operation on an entity. It is a generated TypeScript function, `payInvoice(input, context)`, and calling it is the whole interface: there is no transport in v1 ([ADR-0005](../decisions/0005-core-interface-is-a-function-call.md)). The second argument is the *action context*, one flat object whose type, `ActionContext`, the application declares once; `actor` is the one key Mesh reads, every other key is the application's ([ADR-0059](../decisions/0059-action-context.md)). It is never ambient, because Ash removed its ambient actor and tenant in 3.0 for "subtle bugs" ([research synthesis](../research/synthesis.md), section 8, "Do differently").

The function body lists the phases in order, written out for that action, not a call into a generic `runAction` ([roadmap](../roadmap/roadmap.md), M2; [ADR-0003](../decisions/0003-generated-code-carries-behaviour.md)).

An action has one `input` section and two execution blocks ([ADR-0053](../decisions/0053-validate-then-do.md), amended by [ADR-0067](../decisions/0067-members-imports-input-static-files.md)):

- **`input`**: member lines such as `&paidAt` take declarations unchanged; typed lines such as `decimal :percent` declare arguments. Duplicate names and options on member lines fail the build.
- **`validate`**: `check :label [ that code message ]`, with `when=` on the check for a condition. It is for rules across fields or about stored state; a rule about one field goes on its line (`decimal :amount min=0`) and is checked in phase 2. It runs first, before the input is applied. `self` is the record as it is stored (on a create, the new record Mesh builds, with its defaults), and `input` carries what the caller sent, member inputs and arguments alike; a check that wants the value the action will store reads `input.x ?? &x`. `before` is not available: reading it in a check is the build error `mesh_check_before`.
- **`do`**: steps, run in written order once the member inputs are applied, so `self` holds the caller's values and `before` the stored record (`null` on a create). v1 steps are `set` (`&field=value` lines), `when=cond` with nested steps, `load=[...]` and `run(...) { }` for one-off plain code.

`always` blocks under `actions` (scoped with `types=` and `actions=`) add a shared `validate` and `do` to every action in their scope; their checks run before the action's own, and their steps before the action's own.

What `self` holds depends on where a function runs ([ADR-0053](../decisions/0053-validate-then-do.md) and [ADR-0055](../decisions/0055-policies-are-core.md), both amended 2026-10-11):

| Where | `self` is |
|---|---|
| `validate` | The record before the input is applied: on an update or destroy the stored record, read under the lock; on a create the new record Mesh builds, with its defaults and a `uuid` or `string` key. The caller's values are in `input`; `before` is not available |
| A `do` step | The record with the member inputs applied, as the earlier steps left it; `before` is the stored record (`null` on a create) |
| A `run [after=:write]` step | The record as written, with an `integer` key filled |
| A policy on a read | The row |
| A policy on an update or destroy | The stored record, before the input; the caller's values are in `input` |
| A policy on a create | The new record before the input, as `validate` sees it; the caller's values are in `input` |
| A computed field | The loaded record |

## The eight phases

```text
enter -> cast -> plan -> pre-check ->
  [ transaction opens -> read with lock (or build the new record)
    -> policy checks that read the record -> lock -> validate -> apply the input
    -> do -> data layer -> run [after=:write], publish, relate ]
  -> commit -> after commit
```

| # | Phase | What happens | Extension point |
|---|---|---|---|
| 1 | Enter | The call arrives with its action context. | Transports (none in v1) |
| 2 | Cast | Only members and arguments listed in `input` pass, in one input object; values are cast and checked against their line's rules (`min`, `max`, `match`). On a create every accepted field that is required and has no default must be sent; on an update none must. An unknown field is an error, not dropped. | Attribute types |
| 3 | Plan | The generated function follows the plan fixed at build time (below). | Steps |
| 4 | Pre-check | Policy checks that need no stored record run first. | Authorizer slot |
| 5 | Transaction | Opens, and runs in the order below: the row read with a write lock (a create builds its new record instead), the policy checks that read the record, the `lock` comparison when one reaches the action ([ADR-0100](../decisions/0100-the-lock-step.md)), `validate`, the member inputs applied, the `do` steps; a locked update writes its version plus 1 with the row. | Policy checks |
| 6 | Data layer | Calls go through the one data-layer contract; an atomic update is one statement. A create fills each attribute from input, then from its default, then from the column default; an update sends only the keys the call provided; a destroy returns `void` and raises `NotFoundError` when its key names no row. After the write, still in the transaction, the steps marked `after=:write`, the `publish` steps and the `relate` steps run in written order; a `relate` makes a has-many's rows follow the caller's list through the related entity's own actions, with the caller's context ([ADR-0100](../decisions/0100-the-lock-step.md#amendment-2026-11-17-the-relate-step)). | Data layer |
| 7 | Commit | The transaction closes. | none in v1 |
| 8 | After commit | The typed result, with anything named by `load`, or a classed error. | Tracer |

([research synthesis](../research/synthesis.md), section 17; [roadmap](../roadmap/roadmap.md), M2 and M5.) There is no `after-commit` step: an effect after commit is a `publish` plus a `listen` handler (a listener), the handler kind beside `process` ([ADR-0079](../decisions/0079-commands-events-and-the-outbox.md)).

Inside the transaction the order is fixed ([ADR-0053](../decisions/0053-validate-then-do.md), amended 2026-10-11):

1. **Read with lock.** An update or destroy reads its row under a write lock; a missing row is not found. A create builds its new record instead: the defaults, the stamped timestamps, a `uuid` or `string` key, and `null` in every member nothing has filled yet. An `integer` key stays `null` until the write.
2. **Policy checks that read the record.** They see that record, before the input, and read the caller's values from `input`. A caller who may not run the action is told forbidden, never which checks their input fails.
3. **`validate`.** Every check runs on the same record and `input`, and every failure is collected.
4. **Apply the input.** The member inputs the caller sent are applied to the record; one the caller left out keeps the stored value (on a create, the default).
5. **`do`.** The steps run in written order, with `before` holding the stored record (`null` on a create).
6. **Write.** The data layer writes the row (phase 6).
7. **`run [after=:write]`.** The steps after the write run with the record as written, inside the same transaction.

## Composition

An action can call other actions in its own transaction ([ADR-0068](../decisions/0068-actions-compose-through-actions-and-tx.md), amended by [ADR-0086](../decisions/0086-entity-values-privileged-barrels-and-fqns.md)). A `run` body, and a `check`, `when` or `set` value written as a function, call the entity values the file declares or imports, and `Mesh.privileged`, a member of `Mesh` like `Mesh.isSystem` in an expression:

- `Claim.end(input, context)`: an entity call. It joins the running transaction and runs the called action's whole lifecycle, its authorizer slot included. It carries only the context it is passed ([ADR-0086](../decisions/0086-entity-values-privileged-barrels-and-fqns.md#decision)); nothing is inherited from the calling action, and `{ ...context, system: true }` acts for the system with the human `actor` kept.
- `Mesh.privileged(Claim).read(input)`: the entity's read actions with the caller's `filter`, `sort`, `limit` and `offset`. They read inside the transaction, so they see the rows written earlier in it, at the transaction's instant (`%.now`), and they skip the read authorizer.

An application gets the same calls from the `transaction(fn)` that the project's generated `#mesh` exports and that each binding has beside `run`. It opens a transaction, or joins the running one, hands `fn` nothing, takes no context, and resolves with what `fn` resolves with.

**How it is wired.** Mesh keeps a *call frame* in async context (`AsyncLocalStorage`, which the SQLite adapter already uses). It holds the binding in scope, which is the innermost `run` or `transaction` of a binding or else the one `connect()` opened, and, while an action runs, that action's transaction, the transaction's instant, its context and label. No user names it. An entity value's method looks up the binding in scope in the frame and runs that binding's bound function, which is the generated action. The binding holds each entity's bound actions and read bodies, keyed by fully qualified name, built once in `bind` by walking the barrels ([generated code](./generated-code-and-guard.md#binding-and-barrels)). Joining, rollback-only and one-at-a-time come from the data layer, not from the frame. The frame keeps four rules that a call needs and the data layer cannot know:

- *Read-only results.* The generated action records its label in the frame while it runs a step, a check, a `set` value or a policy. An entity call or a `Mesh.privileged` read made under a label returns read-only views; one made in an application's `run` or `transaction` returns plain results.
- *The instant.* One transaction, one time ([ADR-0012](../decisions/0012-expression-semantics.md)): the call that opens the transaction pins the clock once, and `%.now` reads that instant everywhere in it. A nested action call joined to the transaction takes the caller's instant from the frame instead of pinning its own, and a `Mesh.privileged` read inside it reads the same one. The application's `transaction(fn)` pins one instant when it opens the transaction (or keeps the running one when it joins), so every action `fn` calls reads it too. A call or read outside any transaction pins its own. Code that needs the real time uses `new Date()`. Why: PostgreSQL's `now()` is the start of the transaction for every statement in it, so a composition stamps the same times whether it is written in a step or in application code.
- *A call after its transaction ended.* The frame names the transaction's operations object. A call whose frame names a transaction that is no longer the layer's current one is refused with a `FrameworkError`: without that, a call that was not awaited inside a step would open a transaction of its own after the first one committed.
- *Where `Mesh.privileged` may not run.* While a computed field or a read policy is evaluated the frame is marked, and `Mesh.privileged` throws a `FrameworkError` naming the field or policy, as does an entity's action called there, so a helper cannot hide a call from the build errors `mesh_model_computed_composes` (computed fields) and `mesh_policy_read_privileged` (a read policy calling `Mesh.privileged` directly). A computed body that is `async` or uses `await` is the build error `mesh_model_computed_async`, and one that returns a promise anyway is refused at run time, naming the field. A raw query, `query` from `#mesh` ([ADR-0087](../decisions/0087-raw-sql-escape-hatch.md), accepted by the lead for Option E pending the operator), is refused the same way: under the mark it throws synchronously, naming the field or policy. No build error covers it, since an entity file reaches it only through a helper.

**Import cycles.** The actions file of `Claim` calls `Task` and the one of `Task` calls `Claim`, so each imports the other through its expressions file. ES modules allow that as long as no module reads an imported value while it is first evaluated, and generated modules read an entity value only when an action runs.

A call that fails fails the transaction. A nested call joins through the data layer's re-entrant `transaction`. When a joined call fails, the layer marks the transaction for rollback. The transaction is rollback-only from then on: the outer commit rejects even if the caller caught the error. Savepoints may come later as an opt-in. Why: it makes "a throw anywhere rolls everything back" true. The outermost call then rejects with a `FrameworkError` whose `cause` is the nested error, even when the caller caught it. The call joins before the called action casts its input, so a cast failure counts too. An uncaught nested error reaches the caller as itself.

An entity method called as imported from its module (`#mesh/domain/<module>`) follows the same rule inside a transaction: its cast runs before it joins, so a failed cast goes through the layer's `transaction` first (`castInput` in `@meshfw/runtime`), joins and marks the running transaction, and rethrows. At top level, outside any transaction, the caller gets the cast error at once: `refuseIfFailed()` says the call would not join, so nothing opens and no lock is taken, and a bad request never waits behind a running transaction. Once a call has failed a transaction, a later call that joins it, an entity call or a nested `transaction`, is refused before it casts its input or runs anything, with a `FrameworkError` whose `cause` is the first failure: code that keeps going after a caught failure does no work and has no side effect inside a transaction that rolls back anyway ([data layer](./data-layer.md)). A `transaction` called inside another joins it; it takes no context, and each call inside passes its own.

Calls joined to one transaction run one at a time. Siblings started together, as with `Promise.all`, run in the order they were made, each after the one before it settled, so two read-then-write calls on one row cannot both read before either writes: two parallel deposits add both amounts. A call made from inside a joined call queues behind that call's own calls only, so nesting never waits for itself ([data layer](./data-layer.md)). It follows that a joined call must never await a call that was joined after it from the same frame, for example through a promise the two share: the later call's turn comes only once the awaiting call settled, so the transaction hangs.

A chain of nested action calls (an action, or its policies, steps, `set` or `validate` functions or helpers, calling an action while it runs) more than 1,000 deep throws a `FrameworkError` naming the called action and the chain's root. Reads count as calls; `Mesh.privileged` reads do not; questions (`Mesh.can`, `Mesh.checkPolicies`) keep their own cap of 32. The depth follows the async call chain, not the transaction, since a pre-check runs before the transaction opens. Only parents still running count: a call started after the one before has settled (a timer that fires later) starts a new chain; one started while it runs (a `queueMicrotask`, a `.then`, a call left un-awaited) counts. Every later nested call under the root throws the same error at entry, so the work stays bounded even when a helper catches. The root rejects with the cap error only when its own error came from the cap, and never rethrows it after it settles: a root that fails for its own reason after a seam caught the cap error reports its own error. Otherwise the error is an ordinary failed nested call: inside a transaction it fails the transaction, the real one even when it is thrown inside a question, so nothing is written even when a helper caught it; outside one (a `beforeTransaction` or `afterCommit` seam, application code) a catch decides, and a throw in `afterCommit` still does not fail the call. Why: without a cap a cycle in the data or the code recurses until memory runs out, which on a server ends every request; 1,000 leaves any real tree alone and still stops a cycle in milliseconds.

What is handed over is read-only. A record that an entity call or a `Mesh.privileged` read returns to an entity file follows the same rule as `self` and `before`: it is a read-only view, and a change made in place never reaches storage. In an entity file, `structuredClone` returns a plain copy the function can change. A helper module the entity file imports gets the platform's own `structuredClone`, which throws a `DataCloneError` on a read-only view; it copies with `cloneValue` from `@meshfw/runtime`, which is what the entity file's `structuredClone` is. A call made in an application's `run` or `transaction` returns plain records.

**After the write.** A `run [after=:write]` step runs once the action's own row is written, inside the transaction, with the stored record as `self`. On a create, that record carries its key: a `uuid` or `string` key Mesh filled when it built the record, or an `integer` key the data layer filled at the write, which is `null` in every function that runs before it, and typed so. On a destroy, `self` is the deleted row as it was. The other steps run before the write. A `when` around an after-write step is evaluated once, before the write, with the record as the earlier steps left it. `explain` lists these steps under "after write". An action that has an after-write step returns the row read again by key once those steps ran, so a step that changed the action's own row through an entity call is in the result; only these actions pay for the extra read.

A nested call that changes the caller's own row must come after the caller's write. Before an update writes, if any call made during its earlier phases wrote anything, the update reads its row again by key and compares it with the copy it read under the lock. A difference means a nested call changed or deleted this very row, so the update's checks and steps decided on a stale row, and the update rejects with a `FrameworkError` that says so and says to move the call to a `run [after=:write]` step. A nested write to another row passes.

## A service operation

A service's operation ([ADR-0097](../decisions/0097-the-service-construct.md)) is called on its generated value, `Lists.retire(input, context)`, and runs `runOperation` in `packages/runtime/src/entity.ts`, in this order:

1. **Enter.** On the binding in scope, else the connected one, counted in flight so `disconnect()` waits for it. It is refused (a `FrameworkError`) while a computed field or a read policy is evaluated, inside a `Mesh.checkPolicies` question, and inside another operation's body or an action's transaction, a step, check, policy or helper of them included; the last fails the running transaction, since an inner operation would widen the outer one's `uses` lines. The instant is pinned once: the joined transaction's, else a new one, for the policies and the body alike.
2. **Cast** with the operation's generated schema (`InvalidInputError`).
3. **Pre-check.** The service's covering policies through the same `authorizer` an action uses: the checks that read only `actor`, `input` and `context` run before any transaction, and a denial is `ForbiddenError` naming the service and the operation. None covering is forbidden.
4. **Transaction.** One transaction, joined when one is running, as an application `transaction(fn)` opens one: no `beforeTransaction` seam, for the operation or for the calls inside it, which join it. The remaining policy checks run first, in a store that does not carry the operation, so what a policy reads is the policy's and not held to `uses`.
5. **Body.** The authored `run` function, in a store that carries the operation's label and `uses` lines. There, an entity call (`dispatchCall`), a `Mesh.privileged` read and a `Mesh.checkPolicies`/`Mesh.can` question the lines do not list are refused through `failNested`, so the transaction rolls back even when the body catches the error. A listed action's own steps, and what a listed read loads, run in that call's store and are not checked. Entity calls resolve with plain values, and the operation resolves with what the body returns.
6. **Commit and after commit.** `afterCommit` runs once, with every change, when the operation opened the transaction.

## The plan: chosen at build time

The plan is chosen when the project is built, once, and printed by `mesh explain <entity> <action>` ([roadmap](../roadmap/roadmap.md), M5). `explain` is tested in the compiler and the CLI; no example commits its output yet. At run time phase 3 does not choose anything; it runs the steps in the order the plan fixed, and it still gets its own tracing span once tracing returns. Until atomic updates return after Mesh 1.0, every update or destroy is read-then-write and `explain` says so ([ADR-0072](../decisions/0072-mesh-1-0-is-the-port-gate.md)).

This is the answer to Ash's bug #2969, fixed the day it was reported. In Ash a single-record update runs `change/3` when the changeset is built, then builds a second changeset and runs `atomic/3`. The second keeps attribute values but drops hooks and filters, so a `change filter(...)` stopped working on the atomic path and a non-matching row was written ([Ash runtime internals](../research/ash-runtime-internals.md), section 1.2 and 12.B item 21; [research synthesis](../research/synthesis.md), section 2.2). Mesh picks one strategy before anything runs, and a step never runs twice ([ADR-0017](../decisions/0017-atomic-by-default-and-classification.md)).

## Strategies: atomic or read-then-write

The build infers the strategy from the body; the author writes nothing to choose it ([ADR-0054](../decisions/0054-write-strategy-is-inferred.md)).

The criterion ([ADR-0054](../decisions/0054-write-strategy-is-inferred.md)): A create always runs as one statement (one `INSERT`). An update or destroy runs as one statement when its `check` and `when` conditions read only `input`, `actor` and `context` and its `set` values translate; a `check` or `when` that reads `self` makes it read the row first (locked, in the same transaction) and then write. Whether a validation that reads the record is folded into the write statement is decided in M10; until then nothing that reads the stored record is folded ([ADR-0044](../decisions/0044-folding-record-reading-validations.md)). A `run` step, and a `check`, `when` or `set` value that cannot be translated, also make the action read first; none of these is an error. A destroy whose only reason to read is policy checks that read the record runs as one guarded `DELETE` when those checks translate and the data adapter declares `policy-guards`; without the capability it reads first, which is not an error either ([ADR-0054](../decisions/0054-write-strategy-is-inferred.md), note of 2026-11-17).

**Atomic** is one statement, no read first, so a concurrent writer cannot slip between a read and the write. Translated `set` values fold into the `UPDATE` assignments (a literal, an input value, `&count + 1` for `&count`). Conditions that read only `input`, `actor` and `context` run in memory before the statement.

A single-record update is atomic: its changes fold into the statement. A bulk action runs record by record (the `stream` strategy), and batched-atomic bulk writes come later ([ADR-0017](../decisions/0017-atomic-by-default-and-classification.md)).

**Read-then-write** is everything else. The action reads the row with a write lock (a row lock on Postgres, an immediate transaction on SQLite), runs `validate` and then `do` in memory with the in-memory forms, collecting every failed check, and writes, all in one transaction, so two calls cannot both act on the same stale row. The data-layer contract gains a "read for update" call for this in M5 ([data layer](./data-layer.md)). `explain` prints "read then write" and names the line that required it.

In v1 there is no zero-row re-read and no conflict error.

Atomic actions need the data adapter capability "atomic expressions"; an adapter without it fails the build at the action ([data layer](./data-layer.md)).

In Ash the decision is a ladder of `{:not_atomic, reason}` results scattered across three files ([Ash runtime internals](../research/ash-runtime-internals.md), Implications for Mesh, item 3), and its compile-time check only warns; the failure comes at run time (same file, section 2.2). Mesh decides once at build time and shows the decision.

## Creates

A create has no stored record, so Mesh builds a new one: the declared defaults, the stamped timestamps, a `uuid` or `string` key (a time-ordered UUID, the same value the data layer would have given), and `null` in every member nothing has filled yet. A create's policy checks and `validate` see that record as `self`, before the input, and read the caller's values from `input`: `input.list`, not `&list`, which is still empty. Reading in a create's check a member the create takes as input draws a build warning (`mesh_check_not_applied`), and so does an operator over a required member nothing has filled (`mesh_check_unfilled`), since the member is `null` on every create and a result that depends on it is unknown: a check whose `that` is unknown fails, one whose `when` is unknown is skipped. Mesh does not tell whether the read decides the result (`&n > 0 || true` does not), so the warning says only what happens when it does. They are warnings, not errors, because a check that also runs on updates can mean the stored value. Reading a related record is a query inside the transaction, through `Mesh.privileged`, before the insert ([ADR-0055](../decisions/0055-policies-are-core.md)). The member inputs are then applied, `do` edits that record, and the row is inserted ([ADR-0053](../decisions/0053-validate-then-do.md)). An `integer` key is filled by the data layer at the insert: it is `null` in the checks and the steps before the write, and the generated types say so; a `run [after=:write]` step reads it.

## Where policies run

Policies are core ([ADR-0055](../decisions/0055-policies-are-core.md)). They are the simple tier: allow and deny checks, read policies as query filters, and a structured breakdown. The policy formula is kept in a form a SAT solver can take, so one can be added later ([ADR-0022](../decisions/0022-policies-simple-tier-as-extension.md)). A policy passes when none of its `forbid-if` holds and, if it has any `authorize-if`, at least one holds; nothing depends on the order of checks or of policies. An action passes only if every policy covering it passes; an action no policy covers, and every action of an entity without a `policies` section, is forbidden. An unknown result fails closed: an unknown `forbid-if` forbids, an unknown `authorize-if` does not authorize, and an unknown `when=` fails its policy (a `when=` that is false means the policy does not apply to the call). Coverage is static, from `actions=` and `types=`: when every policy covering the action has a `when=` that is false, none applies and the call is denied too, a write with `ForbiddenError` that names those policies and a read with no rows. A policy with no `authorize-if` and no `forbid-if` would pass every call it covers, so it is a build error; a policy that lets every caller through says so with `authorize-if=() => true`. A denial is `ForbiddenError`, which names the entity, the action and the policies that failed, and carries `breakdown`: plain data, one entry per check that ran, with its result (`true`, `false` or `null` for unknown) and whether it decided. When no policy covers the action, the error shows an open policy to copy.

The slot has two places: one before the transaction for checks that need no stored record (`isStaff(actor)`), one inside it for checks that read the record. A policy sees `self` as `validate` does, before the input is applied: the stored record on an update or destroy, the new record Mesh builds on a create; it reads what the caller sent from `input`. A policy check that reads the record runs right after the locked read and before `validate`, or, on a destroy that runs as one statement, inside the delete statement, so a caller who may not run the action is told forbidden, never which checks their input fails. A read policy becomes a filter on the query, so a row the caller may not see is not found. Every update loads the row under a lock and evaluates the check in memory on it, so a denied caller is told forbidden, with the breakdown. [ADR-0046](../decisions/0046-denied-atomic-write-outcome.md) option B is built for destroys: on a destroy that runs as one statement the checks compile into the statement as an expression that raises, each data adapter supplying it, so a denied caller is told forbidden there too, with the same breakdown, as in Ash; a one-statement update comes with atomic updates. A record-reading check written as plain code keeps a write on the read path, and on a read it is a build error.

Ash authorizes writes in six places ([Ash runtime internals](../research/ash-runtime-internals.md), Summary), one of which (filter checks on non-atomic update and destroy as a SELECT before the transaction) is a check-then-act gap. Mesh keeps the pre-transaction place only for checks that read nothing stored.

### Permission questions

A permission check is a function under `Mesh` that takes the action function, then the call's own arguments: `Mesh.checkPolicies(Todo.complete, input, context)` resolves to `{ allowed, breakdown }` and changes nothing, and `Mesh.can(Todo.complete, input, context)` resolves to `true` exactly when `Mesh.checkPolicies` for the same arguments resolves with `allowed` `true`. The runtime recognises the action function through a module-private `WeakMap` it fills when it builds the entity value: nothing is added to the function, and user code cannot forge an entry.

Such a call (a question) gives the call's own decision. It runs the call's checks in the call's order on the binding the call would use, so its breakdown equals the `ForbiddenError`'s. It runs no seam, no `validate` and no step, and writes nothing. Inside a running transaction it joins it and reads its instant; outside one it reads in its own. Where the call would throw before deciding (`InvalidInputError` for a failed cast, `NotFoundError` for a row it would not find) the question throws the same, and a denial resolves with `allowed: false`, never a `ForbiddenError`.

In an entity file `Mesh.can` and `Mesh.checkPolicies` follow `Mesh.privileged`'s placement: allowed in a function that runs inside an action (a step, a plain `set` or `validate`), refused in a computed field (`mesh_model_computed_composes`), and refused in every policy, read or write, with the build error `mesh_policy_asks` at the call. Hidden in a helper, they throw while a computed field or read policy is evaluated, and run in a write policy. `mesh_policy_asks` covers a call written as `Mesh.can(...)` or `Mesh.checkPolicies(...)`, an alias, `Mesh?.can`, `Mesh["can"]` and a template key; a read of the whole `Mesh` value (`const M = Mesh; M.can(...)`) stays legal and hides a call as a helper does. A question about a destroy that runs as one statement takes the read path: the row is read under the lock and the policies run in memory, so the answer is the call's and nothing is deleted. The question for an atomic update, and for a read whose policy is folded into its query, comes with M10 ([ADR-0072](../decisions/0072-mesh-1-0-is-the-port-gate.md)).

The name is `checkPolicies`, not `authorize`: in Pundit, CanCanCan and Laravel `authorize` throws on a denial, so a guard written `await Mesh.authorize(…)` would let every call through. How a question answers for a read, which checks it marks decisive, and what it refuses while it runs are the rules in the list that follows.

The rules of a question:

- A read's question answers whether the read is allowed at all: a read whose covering policy denies the caller, whose `when`s are all false, or that no policy covers answers `allowed: false`.
- On an allowed answer, `decisive` marks, in each covering policy, the `authorize-if` checks that held, or its `forbid-if` checks when it has none. A denial is unchanged.
- When every check reads only the caller and they pass, the question decides before it reads the row, so a missing row answers `allowed: true` and only the call throws `NotFoundError`.
- While a question is answered, no write action starts through any binding of the project: it is refused before its cast with a `FrameworkError` that `checkPolicies` throws, even when a policy helper catches it, and no seam runs. Reads run as they would, an error in one never fails the running transaction, and the mark stays on work the policies leave running after the answer.
- Out of reach, and documented in the code: a helper writing through a data layer it holds itself, bindings of another project, and work handed to code whose async context was made outside the question.
- `mesh-api.d.ts` types the input as `Parameters<A>[0]` for `A extends ActionFunction`.
- A question asked more than 32 deep, each inside a policy of the one before, throws a `FrameworkError` that sticks to the outermost question: every question under it throws it at entry and the outermost throws it when it settles, even when a helper caught it, so a call from outside rejects with it, and a call whose own policy helper asks and catches is denied with `ForbiddenError`.
- Under a mark (a question, or a computed field or read policy being evaluated) every refusal throws synchronously: an action call, `Mesh.privileged`, a privileged handle's reads, `Mesh.can`, `Mesh.checkPolicies`. Outside a mark every error is a rejected promise.
- A raw query (`query` from `#mesh`, [ADR-0087](../decisions/0087-raw-sql-escape-hatch.md)) made inside a question runs as a read on the question's probe layer, which forwards the adapter's `query` operation and refuses every write; a raw query that fails there never fails the running transaction.

::: callout info "What a generated action does (M8a)"
Every action runs its policies. The build sorts each check: one that reads only `actor`, `context` and `input` runs once, before the transaction and before the `beforeTransaction` seam, so a call it denies runs no seam; one that reads `self` or a related record, or, in a write action's check, calls `Mesh.privileged` or any function its file imports (the build cannot read what that function reads, [ADR-0086](../decisions/0086-entity-values-privileged-barrels-and-fqns.md)), and any other plain code the build cannot read, runs inside the transaction before `validate`, on the locked row of an update or destroy, or on a create's new record before the input. A check that reads `before` (`mesh_policy_before`), calls an entity's action (`mesh_policy_acts`) or asks another action's policies with `Mesh.can` or `Mesh.checkPolicies` (`mesh_policy_asks`) is a build error, and so is an `actions=` that names an action the entity does not have (`mesh_reference_unknown_action`). A policy with no check (`mesh_policy_no_checks`), an empty `actions=[]` and a registered check called with the wrong number of arguments (`mesh_expression_arity`) are build errors too, and a create policy that reads the record gets a warning (`mesh_policy_not_applied`), since it sees the new record before the input. An update or destroy of a row that does not exist answers `NotFoundError` before any record-reading check runs. A read casts its input, then runs its policies; a read policy that reads only the caller gives the whole result or none; one that reads the record is folded into the query (M10): the checks that read only the caller run in memory first, and the rest are lowered at build time to condition literals, bound with the caller's scope and combined row by row, so a row is returned when some covering policy applies to it and every one that applies passes, with an unknown `when=` or `forbid-if` failing as in memory. Such a check that has no SQL form is `mesh_expression_not_sql`. A read's own `filter` and `sort` run as SQL in its one query, after its policies admitted the caller: the build lowers them to condition literals, and the read binds each and hands it to the data layer as `where` and `order`. What a caller loads runs the read policies of the entity it reaches, with the caller's scope, on the read's result and on a write's `load=` step at every level: a relationship the caller may not read comes back empty (`[]` for a has-many, `null` for a belongs-to or a has-one, so the caller's type of a loaded belongs-to is `T | null`), a `count` 0 and the other rollups `null`, never an error. The load decides those policies first and does not query a relationship they deny unless a computed field the caller named reads it, so a caller denied a required belongs-to whose row is gone gets `null` rather than an error; on a load, a read policy's `input` is empty. A computed field's body runs no policy on what it reads: it is the entity's own rule, as `Mesh.privileged` is, so `count :n of=&comments` counts what the caller may read and a body returning `&comments.length` counts every comment. A relationship to an entity whose policies cover other actions but not its `read` gets the warning `mesh_policy_load_uncovered`, since no caller's load of it returns anything. A load whose target has a read policy that reads the record keeps only the related rows it admits: the condition goes into the query of the related rows (a has-many lists fewer, a belongs-to or has-one it excludes is `null`, a rollup aggregates only the rows each entity its path reaches admits, a link entity's included, each table of the route queried with its entity's condition), and a related row a computed field the caller named reads for itself is loaded whole for the body and narrowed for the caller. Reads and loads through `Mesh.privileged` run no policies, and their types keep a required belongs-to non-null. A nested call is checked against the nested action's policies with the context it is passed; a step that must run an action the caller may not run passes `{ ...context, system: true }`, and the nested action's policy admits it with `Mesh.isSystem(context)`. A destroy whose record-reading checks translate is one statement that evaluates them itself, on an adapter that declares `policy-guards` ([ADR-0046](../decisions/0046-denied-atomic-write-outcome.md), option B); atomic updates are not built, so no update folds a policy check into its statement yet.
:::

## Arguments and loads

Typed lines in `input` declare arguments not stored as sent, for example `decimal :percent min=0 max=100`. Member lines such as `&paidAt` take fields as declared. They share one section and one caller object; a duplicate name is a build error. Arguments reach code as `input.percent` and are cast like attributes ([ADR-0067](../decisions/0067-members-imports-input-static-files.md)). A `load=[...]` step names relationships or computed fields to load onto the returned record; it writes nothing ([ADR-0053](../decisions/0053-validate-then-do.md)). A load that cannot be served is a run-time error, never skipped.

## Errors

`validate` collects every failed check, not the first. Failed checks raise one `InvalidInputError` whose `code` is always `mesh_input_invalid`; it has one issue per failed check, each carrying the check's label, its declared `code`, the path, the message and the position of the `check` tag. Each `Issue` has `label`, `code` and `source`, all three required and nullable. `ForbiddenError` carries a `breakdown`, `NotFoundError` is constructed as `NotFoundError(entity, key)`, and the arrays an error carries are frozen and readonly. Error classes start with invalid input, not found and framework in M2; M5 adds the hierarchy, M8 the forbidden class.

How a failed rule reports its `.mesh.mx` position is open: [ADR-0039](../decisions/0039-run-time-error-positions.md) is Proposed. The working assumption is that the position is carried as data in the generated code, not through source maps, partly because Bun's `findSourceMap` returns `undefined` ([research synthesis](../research/synthesis.md), section 12, risk 3).

## Tracing

Tracing comes after Mesh 1.0 ([ADR-0072](../decisions/0072-mesh-1-0-is-the-port-gate.md)): until then generated code opens no spans and imports no OpenTelemetry package. The design below stands for when it returns.

Each phase gets one span through the OpenTelemetry API, which does nothing unless the application installs an SDK ([ADR-0029](../decisions/0029-tracing-opentelemetry-api.md); [roadmap](../roadmap/roadmap.md), M5). Ash telemetry cost 15 to 23% of a create, so M5 measures the cost with no SDK ([research synthesis](../research/synthesis.md), section 6, item 7).

## Example: `pay`

From the reference file in [ADR-0050](../decisions/0050-entity-file-syntax.md):

```mx
update :pay
  input
    &paidAt
  validate
    check :invoiceIsSent [
      that=() => &status === :sent
      code="invalid_state"
      message="only a sent invoice can be paid"
    ]
    check &invoiceHasLines
  do
    set
      &status=:paid
      &paidById=({ actor }) => actor.id
    when=() => &amount > 10000
      set
        &needsReview=true
    load=[&customer]
```

and the `always` block that adds `check :dueAfterIssue` (`(input.dueOn ?? &dueOn) >= (input.issuedOn ?? &issuedOn)`) to every create and update, and the policy `:staffWrites types=[:create, :update, :destroy]` with `authorize-if=({ actor }) => isStaff(actor)`.

The checks read `&status` and `&lineCount`, so the build makes `pay` **read-then-write**; `explain` names those checks.

A check's `message=` is fixed text, as above, or a function of the same arguments as `that=` and `details=`: `` message=({ self }) => `invoice ${self.number} is not sent` ``. The function runs only for a check that failed (a check that passes, or that `when=` skips, never computes it), reads what `that=` can read, including loaded relationships, and may be `async`. The issue carries the string it returns. A function that throws, or returns anything but non-blank text (a blank string, `null` and `undefined` included), fails the call with a `FrameworkError` that names the entity, the check and the line of the check in the entity file; the error replaces the `InvalidInputError`, so a failure is never reported with the wrong text.

1. **Enter.** `payInvoice({ id, paidAt }, { actor })`.
2. **Cast.** `id` and the member input `paidAt` pass; anything else is an error.
3. **Plan.** Read with lock, then write.
4. **Pre-check.** `isStaff(actor)` reads nothing stored, so `:staffWrites` runs here. A non-staff caller is forbidden before the transaction opens.
5. **Transaction.** Opens; the invoice is read with a write lock; a missing invoice is not found. No policy reads the record, so `validate` runs next, on the stored invoice, with the supplied `paidAt` still in `input`: the `always` check `dueAfterIssue` (`pay` sends no dates, so it compares the stored ones), then `invoiceIsSent` and `invoiceHasLines`, a named check that the entity declares once in its `checks` section and both `send` and `pay` use. If any fails, the call raises `InvalidInputError` (`code` `mesh_input_invalid`) with one issue per failed check (its `message` is the check's text, or what its `message=` function returned) and writes nothing. Then `paidAt` is applied, and `do` runs: the `set` assigns status and payer; `when` sees the record as the `set` left it and, for an amount above 10000, sets `needsReview`.
6. **Data layer.** The row, with `paidAt` and the steps' changes, is written inside the locked transaction.
7. **Commit.** The transaction closes.
8. **After commit.** `customer` is loaded onto the returned record, which comes back typed.
