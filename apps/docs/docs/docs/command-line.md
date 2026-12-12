---
title: "Command line"
description: "The mesh commands, their arguments and flags, exit codes, the build guard and migrations."
---

# Command line

::: callout warning "Not released"
Mesh is not released yet. These pages describe what Mesh will be.
:::

`mesh` builds and inspects your project. It does not run your application's actions. Run it from the project root containing `mesh.config.ts`, after [installation](./quick-start.md#install):

```bash
mesh <command> [options]
```

## Commands and exit codes

| Command | What it does |
|:--|:--|
| `mesh init` | Writes `mesh.config.ts` and the folders, asking where your entity files are and where generated code goes |
| `mesh build` | Reads the entity files and writes `.mesh/`, and a `tsconfig.json` when the project has none |
| `mesh build --check` | The guard: rebuilds in memory, writes nothing, fails on any difference with what is committed |
| `mesh build --typecheck` | Builds, then runs [`mesh check`](#check); fails on a type error |
| `mesh check` | Runs the TypeScript compiler over the project; an error in generated code that came from a function in an entity file is reported at that entity file's line; see [check](#check) |
| `mesh inspect [entity]` | Prints the model as JSON, with the source position of every declaration. `entity` may be shortened to the fewest qualifiers that pick one entity |
| `mesh explain <entity> <action>` | Prints the plan that action's handler follows. `entity` may be shortened the same way |
| `mesh db push [--force]` | Pushes the schema straight to the database. Development only. Both SQL adapters, SQLite and Postgres, add this command; a change that would lose data needs `--force`, and on Postgres a `public` schema that holds objects the project does not declare is refused. An adapter's command never takes a core command's word |
| `mesh migrate generate [--allow <change>]` | Writes a SQL migration into `migrations/` |
| `mesh migrate apply` | Applies the migrations that have not been applied |
| `mesh events forget <name>` | Drops the progress row of a handler, or the row of a subscription, that no longer runs, so it stops holding outbox rows; see [events forget](#events-forget) |
| `mesh events adopt <handler> [--drop <event>]...` | With a bus that declares `multi-process`: drops the named events from a handler's registered union, so a handler that waits at an event no running build lists goes on; see [events adopt](#events-adopt) |
| `mesh events keep <until-delivered\|all>` | With a bus that declares `multi-process`: sets the `keep` recorded for every delivering process; see [events keep](#events-keep) |
| `mesh export generators` | Copies the built-in templates into the project; see [Customising generated code](./customising-generated-code.md) |
| `mesh --help` | Lists the available commands, including those added by enabled adapters and extensions |

Square brackets mark an optional argument; angle brackets mark one you must supply. `--check` changes a build into a read-only comparison. `--allow <change>` permits a named destructive or ambiguous migration change; it never applies the migration.

The `db` and `migrate` commands come from the data adapter, which is why `meshfw` never imports a query library. Enabled extensions can add commands too; `mesh --help` lists the commands for your project.

Exit codes: `0` success, `1` errors were found, `2` usage error. A command that the installed version does not provide yet also exits with `2`, and its message names the release that brings it.

## init

```bash
mesh init
```

Writes the project configuration and folders, asking the same questions as the starter. See [Configuration](./configuration.md) for the file it writes; the [Quick start](./quick-start.md) creates a complete runnable app instead.

## build

```bash
mesh build
```

Reads your entity files, checks them and writes the types, action functions, input validators and schema to the configured output folder. A project without a `tsconfig.json` at its root gets one, after a successful build, and the build prints `wrote tsconfig.json (target ES2025)`; an existing one is never changed (see [TypeScript target](./configuration.md#tsconfigjson)). Rebuild after changing an entity file, then commit the source and generated changes together. `mesh build` does not run the TypeScript compiler unless you ask: run [`mesh check`](#check) as well, because some mistakes in your own helpers, such as a missing `await`, show up only there, or build with `mesh build --typecheck`, which runs it after writing and fails on a type error. `typescript: { typecheck: true }` in `mesh.config.ts` makes every build do so (see [Type check and source maps](./configuration.md#type-check-and-source-maps)). With `--check`, the guard runs first and the type check only when the tree is up to date.

### What a build error looks like

Every diagnostic names the file, the line, the column (both 1-based), the severity and the diagnostic's code, then says what to do. The code is the `mesh_*` name the documentation refers to (lowercase: `mesh_`, a category such as `reference` or `option`, then what went wrong), as `tsc` prints `TS2345`; a mistake in the syntax itself has one too (`mesh_tag_unknown`). An `MX_*` code points at a bug in Mesh or in MX, the parser Mesh reads entity files with, not at your file: report it.

```text
src/domain/todo/todo.mesh.mx:22:9 error mesh_reference_unknown_member &titel is not a member of todo.Todo. Did you mean &title?
```

The same shape is used for an unknown declaration, one the build does not implement, a duplicate input name, a free variable in an expression and a capability the adapter does not declare. Nothing is silently dropped.

### The command line's own codes

A failure the `mesh` command finds itself, rather than in an entity file, has a code of the `cli` category, `mesh_cli_<what>`, at line 1 of the file or path it is about (`mesh_cli_typecheck` is at the line of the error). A usage mistake (an unknown command, a missing or extra argument) has no code: it prints one line and exits `2`.

| Code | Command | Raised when |
| --- | --- | --- |
| `mesh_cli_generated_stale` | `build --check`, the guard before an adapter command | A generated file's bytes differ from what the build produces |
| `mesh_cli_generated_missing` | `build --check`, the guard | A file the build produces is missing from the output folder |
| `mesh_cli_generated_extra` | `build`, `build --check`, the guard | A file in the output folder that the build does not produce |
| `mesh_cli_generated_entry_kind` | `build`, `build --check`, the guard | A symlink, a directory where a generated file belongs, or an entry that is neither a file nor a directory |
| `mesh_cli_generated_access` | `build`, `build --check`, the guard | A path of the output folder cannot be inspected, listed, read or written (its error code, such as `EACCES`, is in the message) |
| `mesh_cli_build_threw` | `build`, `inspect`, `explain` | The build threw an error it does not report itself; the message carries it |
| `mesh_cli_unknown_entity` | `inspect`, `explain` | The entity name matches no entity; the message lists them |
| `mesh_cli_ambiguous_entity` | `inspect`, `explain` | The entity name matches several entities; the message lists them |
| `mesh_cli_unknown_action` | `explain` | The entity has no action of that name; the message lists them |
| `mesh_cli_export_entry_kind` | `export generators` | `.mesh-generators/` or a template in it is a symlink, or not a directory or regular file |
| `mesh_cli_export_conflict` | `export generators` | A template in `.mesh-generators/` differs from Mesh's, so nothing was written |
| `mesh_cli_export_access` | `export generators` | A template cannot be read or created |
| `mesh_cli_export_threw` | `export generators` | The export threw an error with no file-system code |
| `mesh_cli_adapter_command_unknown` | a data adapter's command (`db push`) | The configured data adapter does not provide the command |
| `mesh_cli_adapter_command_threw` | a data adapter's command | The adapter's command threw an error |
| `mesh_cli_events_no_data_layer` | `events` | The configured data adapter is not a data layer the command can open |
| `mesh_cli_events_single_process` | `events adopt`, `events keep` | The configured bus does not declare `multi-process` |
| `mesh_cli_events_threw` | `events` | The runtime refused the change (a live handler, a live process) or the database failed; the message says which |
| `mesh_cli_typecheck` | `check`, `build --typecheck` | `tsc` reported an error, placed where `tsc` put it or at the entity file's line it came from (see [check](#check)), or `tsc` could not run (no `tsconfig.json`, no `typescript` package) |

## The guard

```bash
mesh build --check
```

It runs the whole build, regenerates in memory, writes nothing, and fails if the result differs from what is committed. It catches two mistakes: a hand edit to a file in `.mesh/`, and an entity file you changed without rebuilding.

It is exact because the build is deterministic. The same entity files produce the same bytes, so a difference means something really changed.

Put it in the same script as your tests:

```json "package.json (excerpt)"
"scripts": { "test": "mesh build --check && bun test" }
```

## check

```bash
mesh check
```

Runs the TypeScript compiler (`tsc --noEmit -p tsconfig.json`) over the project, `.mesh/` included, and prints each error the way a build error is printed, with the code `mesh_cli_typecheck`. The functions you write in an entity file are copied into `.mesh/`: a `run` step, a computed field's body, a check, a `set` value, a filter or a policy into `<entity>.expressions.ts`, an event handler's body into `<owner>.handlers.ts`, and a service operation's `run` body or a service policy into `<service>.service.ts`. When `tsc` finds an error in one of them, `mesh check` reports it at the line and column of the entity file, and says where `tsc` found it:

```text
src/domain/tasks/task.mesh.mx:14:17 error mesh_cli_typecheck TS2322: Type 'number' is not assignable to type 'string'. (in .mesh/domain/tasks/task.expressions.ts:48:13)
```

The `self` such a function sees holds the stored fields and only the relationships and computed fields it reads as `&name`, so reading another one, `self.lines` for instance, is reported here at that read: Mesh loads only what a function names, and the field would not be there at run time ([computed](./entities.md#computed)). An error in your own TypeScript files, or in generated code that did not come from an entity file, is reported where `tsc` found it. `mesh check` uses the project's `tsconfig.json` (the one `mesh build` writes when there is none) and the `typescript` package the project installs. It refuses a `.mesh/` folder that is out of date with your entity files, since `tsc` reads the files on disk: run `mesh build` first.

## inspect

```bash
mesh inspect Todo
```

Prints the model as JSON: every attribute with its type and constraints, every action with what it accepts, every relationship, computed field and policy, each with the source position of the declaration it came from. Omit `Todo` to inspect the whole domain.

**Naming an entity.** Names are matched case-sensitively. What you type is shortened as far as it stays unambiguous. With `school/homework/task.mesh.mx` and `work/project/task.mesh.mx` each declaring `Task`, `project.Task` is enough to pick the second, and `Task` alone is accepted while only one `Task` exists. When a name matches more than one entity, `mesh` picks none of them and lists the candidates: `Did you mean school.homework.Task or work.project.Task?`. `mesh` never picks one, even when a name you used before becomes ambiguous because a same-named entity was added. The same shortening applies to every name you type outside an entity file (command arguments, agent tools, names written in configuration); inside an entity file a name comes from an import. A name that matches none lists the entities there are. What `mesh` prints is always the full name, the module's folders as written, a dot and the entity's name (`work.project.Task`), which is also what errors and seams carry. The full form is `[<package>:][<folder>.]...<Declaration>[#<member>]`: `work.Task`, `sales.billing.Invoice#pay`, `billing.InvoicePaid`, `meshfw:Email`. Folders are separated from each other and from the declaration by `.`, `#` introduces a member (an action, a field or a policy), and `<package>:` names a package other than your project. Mesh represents such a name with its `FQN` concept. Under zsh's `extendedglob` option `#` is a glob character, so quote an argument that holds one. It is the first thing to look at when a build error mentions a rule you did not expect, and it is what to paste into a [bug report](https://github.com/svallory/mesh/issues).

## explain

```bash
mesh explain Todo complete
```

Prints the plan the generated handler follows. The entity is named as `inspect` takes it; the action is a second argument. The plan is chosen at build time; the handler then performs it without deciding anything at run time.

```text
todo.Todo#complete (update)
  strategy     read-then-write: every update reads the row under the write lock, checks it, changes it, then writes it
  input        none
  checks       notDoneYet (todo.done)
  steps        set &done = true
  policy       none
```

Each line names a phase of the generated handler:

- **`strategy`** says how many statements the action runs. A create is one insert. Every update reads the row first, under the write lock, and then writes it; a destroy reads only when a check, step or policy can see the record, and a destroy whose policies read the record is one delete that checks them in the statement when they translate to SQL and the data adapter declares `policy-guards`. The plan is fixed at build time.
- **`input`** lists what the caller may send: members, and arguments marked `(argument, not stored)`.
- **`checks`** are the `check`s that run, in order, with each one's `code`. A check from an `always` block is marked `always:` and runs first. A `when` or `details` is shown beside the check that carries it. A `when` line in `validate` is shown once, with the checks it guards indented under it.
- **`steps`** are the `set`, `when`, `load` and `run` steps in written order; a nested step is indented under its `when`.

`explain` prints a plan, not SQL. Queries are assembled at run time from the entity's filter, the caller's filter and the policies, because which of those apply is only known when the call arrives.

## Migrations

During development, pushing the schema is quicker:

```bash
mesh db push
```

It creates the tables and columns and records no history. It is a development tool: never run it against a database whose contents you care about.

For anything you keep, generate a migration:

```bash
mesh migrate generate
mesh migrate apply
```

`mesh migrate generate` compares the committed schema with the model, and refuses a destructive or ambiguous change unless you name it: dropping a column, changing its type, renaming it, making an optional column required.

```bash
mesh migrate generate --allow drop:Todo.title
```

The name after the colon is the entity and the column, without the colon the entity file writes them with.

The migration is a plain SQL file in `migrations/`, and you commit it. Generating never applies anything; applying is a separate, explicit command. So a new machine, and your production environment, reach the same shape with `mesh migrate apply`.

## events forget

```bash
mesh events forget receipt
```

A handler that was removed, or renamed without `renamedFrom`, leaves its progress row behind, and a subscription whose client never comes back leaves its row too; under `keep: "until-delivered"` each holds every outbox row above its position for ever. The deliverer logs such a row (see [Events](./events.md#orphan-rows)); this command drops it, from any process, and prints `forgot the handler receipt, which was at position 41`. It opens the data layer the configuration names and claims nothing.

It refuses a handler the running deliverer registered and a subscription that is open under the running deliverer's claim, so a typo cannot drop live progress; a subscription left open by a process that crashed, whose claim has since lapsed or been taken over, may be forgotten. A name held by both a handler and a subscription is refused, naming both. A name that matches no row is an error, exit `1`; a missing or extra argument is a usage error, exit `2`.

## events adopt

```bash
mesh events adopt notify --drop billing.InvoiceVoided
```

With a bus that declares `multi-process`, several builds may deliver one database during a deploy, and each handler keeps a **registered union**: every event any build has listed for it since the last adoption (see [Events](./events.md#deploys-that-change-a-handlers-events)). A deploy that removes an event from a handler leaves the event in the union, and the handler waits at its next row until the event is dropped. This command drops it. It keeps every event a live process lists for the handler, and drops only the events named with `--drop`; it prints each event it drops, each it keeps with the reason, and the union it leaves:

```text
dropped billing.InvoiceVoided
kept billing.InvoicePaid: listed by pid 4242 on host api-1
adopted the handler notify: its registered union is now billing.InvoicePaid
```

Without `--drop` it changes nothing: it lists the union, saying for each event which live process lists it, or `listed by no live process; name it with --drop to drop it`, prints `Nothing changed` and exits `1`. It refuses, with exit `1`, a handler no live process registers, a `--drop` of an event a live process lists (stop that process first) and one the union lacks. Dropping an event that no live process lists is your decision: a stopped build that lists it, started again, finds that rows of it were passed. In a project whose bus does not declare `multi-process` it exits `1`; a missing name or a `--drop` with no event is a usage error, exit `2`.

## events keep

```bash
mesh events keep until-delivered
```

With a bus that declares `multi-process`, the `keep` in force is recorded in the database and moves only towards `"all"`: a process configured with `keep: "all"` records it, and then no process deletes. This command sets it, `until-delivered` or `all`, and prints what it was: `the recorded keep was "all", now "until-delivered"`. It refuses `until-delivered`, with exit `1`, while a live process runs with `keep: "all"`, naming it. In a project whose bus does not declare `multi-process` it exits `1`; any other value is a usage error, exit `2`.

## Next

- [Configuration](./configuration.md) — what the commands read and which adapter adds database commands.
- [Project structure](./project-structure.md) — what each command reads and writes.
- [Working with AI agents](./ai-agents.md) — `inspect` and `explain` are the tools an agent uses.
