---
title: "Configuration"
description: "Project configuration, the action context, data adapters, extensions and environment variables."
---

# Configuration

::: callout warning "Not released"
Mesh is not released yet. These pages describe what Mesh will be.
:::

`mesh.config.ts` configures the project; `src/context.ts` declares what each action call carries. The [tutorial](./tutorial.md) starts from the starter's configuration and builds a program around it. For commands, flags and exit codes, see [Command line](./command-line.md).

## Dependencies

The [Quick start](./quick-start.md#install) covers CLI installation and the starter. When adding Mesh to an existing project, install the runtime and your chosen adapter alongside `meshfw`:

```bash
bun add @meshfw/runtime @meshfw/data-sqlite zod drizzle-orm @opentelemetry/api
bun add -d drizzle-kit
```

| Package | What it is |
|:--|:--|
| `meshfw` | The `mesh` command, and `Mesh`, which application code imports at run time |
| `@meshfw/runtime` | `defineConfig`, and what generated code imports: the action context's type, the error classes, the data-layer contract. `connect()` loads `mesh.config.ts` in the running program, so the config imports only run-time packages |
| `@meshfw/data-sqlite` or `@meshfw/data-postgres` | Exactly one data adapter |
| `zod`, `drizzle-orm`, `@opentelemetry/api` | Imported by generated code itself, so they are ordinary dependencies of your project, not hidden behind `@meshfw/runtime` |
| `drizzle-kit` (dev) | The schema and migration work behind `mesh db push` and `mesh migrate` |

For Postgres, swap `@meshfw/data-sqlite` for `@meshfw/data-postgres` in the first command.

## mesh.config.ts

One file at the project root, written in TypeScript, so your editor checks it and it can read the environment.

```ts "mesh.config.ts"
import { defineConfig } from "@meshfw/runtime";
import { sqlite } from "@meshfw/data-sqlite";

export default defineConfig({
  domain: "src/domain",
  output: ".mesh",
  data: sqlite({ file: "todo.db" }),
});
```

[`mesh init`](./command-line.md#init) writes this file and asks the same questions the starter asked.

| Key | Required | What it is |
|:--|:--|:--|
| `domain` | yes | The folder holding the `.mesh.mx` files, read recursively, relative to the project root |
| `surfaces` | no | The folder holding the project's surface files, relative to the project root, conventionally `src/surfaces`; see [Surfaces](#surfaces) |
| `output` | yes | The folder generated code is written to, relative to the project root |
| `ignore` | no | Globs, relative to the project root, of `.mesh.mx` files Mesh skips; see [Ignoring files](#ignoring-files) |
| `data` | yes | The data adapter for this project. Exactly one |
| `extensions` | no | The enabled extensions, each one a call that returns an extension |
| `seams` | no | Code your application runs before a transaction, after each write and after a commit; see [Seams](#seams) |
| `events` | no | How the outbox keeps a row (`keep`) and where the events module is (`load`); see [Events](#events) |
| `typescript` | no | `{ target, typecheck, sourceMaps }`: the ECMAScript edition the project compiles against (see [TypeScript target](#typescript-target)), whether `mesh build` runs the type check, and whether it writes source maps (see [Type check and source maps](#type-check-and-source-maps)) |
| `casing` | no | The casing of each kind of name Mesh generates: files, folders, types, tables, columns and more; see [Casing](#casing) |

`domain` may also be a glob or a list of relative paths, when a project has entity files outside the main folder. A folder is read recursively and every `.mesh.mx` file beneath it is an entity file.

### Ignoring files

`ignore` takes one glob or a list of globs, relative to the project root. A `.mesh.mx` file that matches is not part of the project: it is not read, not built, and an error inside it is not reported.

```ts "mesh.config.ts (excerpt)"
export default defineConfig({
  domain: "src/domain",
  ignore: ["src/domain/**/drafts/**", "src/domain/legacy.mesh.mx"],
  // ...
});
```

Patterns match files, so write `src/legacy/**` rather than `src/legacy`. A pattern that matches no entity file produces a warning naming it, `mesh_config_ignore_unused`, since it is usually a typo. `ignore` applies to a `domain` folder, glob or list alike. A glob that reaches outside the project, or one that excludes every entity file, is a configuration error. A file that a kept file imports must not be ignored: importing an ignored file is the error `mesh_reference_ignored_import`. To organise files without excluding them, use a `_name/` folder; see [Project structure](./project-structure.md#the-domain).

`connect()` reads this file, which is why the build, the commands and your application can never disagree about where the data is. There is nowhere else to configure a connection.

### Surfaces

A surface is an entry point for one audience, such as an admin console or a public API: a file whose root line is `surface :name`, which lists the entities that audience may reach (`expose` lines), the actions it may call on each (`action` lines) and the fields that may leave (`fields=`). Surface files sit in the folder `surfaces` names, each in the folder named after its surface (`src/surfaces/admin/admin.mesh.mx` for `surface :admin`), and the build reads them from there. `surfaces` is one folder inside the project, never a glob or a list; it may hold no file yet. A project without the key has no surfaces, and a `surface` file in its domain is the error `mesh_surface_path`.

The surfaces folder must lie outside what `domain` reads: a file both would read is a configuration error, so `domain: "src"` with `surfaces: "src/surfaces"` is refused as soon as the surfaces folder holds a surface file, while `domain: "src/domain"` beside it is the usual layout. `ignore` applies to surface files as to entity files. A surface file imports only the domain's `.mesh.mx` files, and no domain file imports a surface. The build checks each surface against the domain, records it in the model and generates its manifest, `#mesh/surfaces/<name>` ([Surfaces](./surfaces.md)).

### TypeScript target

`typescript.target` names the ECMAScript edition your project compiles against: `"ES2022"`, `"ES2023"`, `"ES2024"`, `"ES2025"` or `"ESNext"`, in any case (`"es2024"` works). Without it the target is the one TypeScript itself uses when a `tsconfig.json` sets none, which is `"ES2025"` for TypeScript 7.0 (`tsc --all` prints it under `--target`).

```ts "mesh.config.ts (excerpt)"
export default defineConfig({
  domain: "src/domain",
  typescript: { target: "ESNext" },
  // ...
});
```

The target decides two things:

- **Which JavaScript globals a function in an entity file may use.** A function may read any global its target declares (`Map`, `TextEncoder`, `Float16Array` under ES2025). A newer one, such as `Temporal` under ES2025 or `Float16Array` under ES2024, fails the build with `mesh_expression_free_variable`, which names the file of the TypeScript library that declares it and the target that has it. Without this check the build would succeed and `tsc` would fail later, inside generated code.
- **The `tsconfig.json` `mesh build` writes when the project has none** (below).

`"ES2022"` is the oldest target, because the code Mesh generates calls `Object.hasOwn`. Any other value, a field other than `target`, `typecheck` and `sourceMaps`, or a `typescript` that is not an object fails the build with `mesh_config_invalid`.

### tsconfig.json

`mesh build` writes a `tsconfig.json` at the project root when there is none, and prints `wrote tsconfig.json (target ES2025)`. It never changes or replaces an existing file, whatever it holds, and `mesh build --check` writes none. The file it writes, for the default target and `output: ".mesh"`:

```json "tsconfig.json"
{
  "compilerOptions": {
    "target": "ES2025",
    "lib": ["ES2025"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "types": ["bun"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["**/*.ts", ".mesh/**/*.ts"]
}
```

`target` and `lib` are your `typescript.target`, so `tsc` sees the same globals the build allowed. `"types": ["bun"]` loads Bun's globals (`fetch`, `TextEncoder`, `Bun`) from `@types/bun`, which the project needs as a dev dependency (`bun add -d @types/bun`). The output folder is listed on its own because `**` does not enter a folder whose name starts with a dot. The `#mesh` specifiers need no `paths`: they come from the `imports` field of your `package.json` (see [Project structure](./project-structure.md)).

Mesh does not read your `tsconfig.json`. If you write your own, keep its `lib` at least as new as `typescript.target`, or `tsc` fails on a global the build accepted.

### Type check and source maps

Both are off unless you set them to `true`; any value other than `true` or `false` fails the build with `mesh_config_invalid`.

```ts "mesh.config.ts (excerpt)"
  typescript: { typecheck: true, sourceMaps: true },
```

- **`typecheck`** makes every `mesh build` run [`mesh check`](./command-line.md#check) after it writes `.mesh/`, and fail on a type error, reported at the entity file's line when it is in code you wrote there. `mesh build --typecheck` does the same for one build. It costs one `tsc` run, about half a second on a small project.
- **`sourceMaps`** writes a standard source map beside each generated file that holds code you wrote in an entity file (`task.expressions.ts.map` beside `task.expressions.ts`, and the same for `<owner>.handlers.ts` and `<service>.service.ts`), and ends that file with a `//# sourceMappingURL=` line. A tool that reads source maps, such as a debugger, can then show the entity file where the generated code came from. The maps are generated files like the others: commit them, and the guard checks them. Bun does not read a source map of a `.ts` file, so a stack trace still names the generated file, and the editor's TypeScript errors do not use them either: use `mesh check` for those. Each change that moves a function in an entity file changes its map. When you turn the option off, delete the `.map` files from `.mesh/`; the build reports them as files it does not produce until you do.

### Casing

Mesh generates names from the names you write: file names from an entity's name, a table from its class name, a key
member from a relationship. `casing` sets the casing of each kind of name, which this page calls a **target**. Each field
names one of five styles, spelled as they look:

| Style | `InvoiceLine` becomes |
|:--|:--|
| `"camelCase"` | `invoiceLine` |
| `"PascalCase"` | `InvoiceLine` |
| `"snake_case"` | `invoice_line` |
| `"kebab-case"` | `invoice-line` |
| `"SCREAMING_SNAKE_CASE"` | `INVOICE_LINE` |

```ts "mesh.config.ts (excerpt)"
export default defineConfig({
  domain: "src/domain",
  casing: {
    files: "kebab-case",
    columns: "snake_case",
    functions: "PascalCase",
  },
  // ...
});
```

A target you leave out keeps Mesh's own rule, in the "Default" column below. The defaults are the names Mesh has always
generated, so adding `casing` with only the targets you want changes nothing else.

| Target | What it names | Default | Styles |
|:--|:--|:--|:--|
| `files` | every generated file of an entity, event, command, concept, service and `handlers` section (`task.actions.ts`, `invoicePaid.event.ts`) | the class name with its leading capitals lowered: `Task` is `task`, `URLImport` is `urlImport` | all five |
| `folders` | the module folders under `.mesh/domain/` and the surface folders under `.mesh/surfaces/`, so the `#mesh/domain/...` and `#mesh/surfaces/...` specifiers | the source folder's or the surface's name as written | all five |
| `classes` | an entity's, event's, command's and service's class: its record type and value, its FQN, and the name other files import it by | PascalCase: `entity :invoice_line` is `InvoiceLine` | all but kebab-case |
| `types` | every other generated type: action inputs (`ArchiveTaskInput`), service inputs, an entity's `Filter`, `Sort`, `Loadable` and `With` types | PascalCase parts: `ArchiveTaskInput`, `TaskFilter` | all but kebab-case |
| `functions` | the functions the barrels export: `bindTask`, `bindTaskReads`, `loadTaskFields` | as shown | all but kebab-case |
| `schemas` | the validators (Zod schemas): `createTaskInputSchema`, `taskFilterSchema`, a concept's `moneySchema` | as shown | all but kebab-case |
| `tables` | an entity's SQL table when it writes no `table=` | snake_case of the class name: `InvoiceLine` is `invoice_line` | all five |
| `columns` | the SQL column of each attribute and each `belongs-to` key member | the member's name as written | all five |
| `actions` | the action an unnamed `on=` takes after its command | the command's class name with its leading capitals lowered: `PayInvoice` is `payInvoice` | all but kebab-case |
| `inverses` | the `belongs-to` Mesh picks as a has-many's inverse because it is named after the entity, and the one it suggests when none exists | the entity's class name with its leading capitals lowered: `TeamMember` is `teamMember` | all but kebab-case |
| `foreignKeys` | the key member of a `belongs-to`: the record property, the filter key and the column it is stored in | the relationship's name and `Id`: `author` is `authorId` | all but kebab-case |
| `lockInputs` | the input `lock &member` adds, and the names in its error's `details` | `expected` and the member: `expectedVersion` | all but kebab-case |

A target whose names become TypeScript identifiers or entity members refuses `"kebab-case"`, because an identifier
cannot hold `-`. File, folder, table and column names take all five: the schema quotes a table or column name that is not
an identifier. Any other value, a style spelled another way (`"SNAKE_CASE"`), or an unknown target fails the build with
`mesh_config_invalid`, naming the target and the styles it takes.

How a style is applied:

- **Words.** A name is split into words the same way for every target. `_`, `-` and any other character that is neither a
  letter nor a digit separate words. A capital after a lowercase letter or a digit starts a word (`invoiceLine`,
  `V2Task`). In a run of capitals, the last one starts a word when a lowercase letter follows it: `HTTPRequest` is `HTTP`
  and `Request`. A digit joins the word before it: `HTTP2Server` is `HTTP2` and `Server`.
- **Acronyms.** camelCase and PascalCase keep the capitals inside a word after the first, so `SendURL` is `sendURL` in
  camelCase, not `sendUrl`. The other styles change every letter (`send_url`).
- **Built names.** A type, function or validator Mesh builds from parts takes the style as a whole: under
  `types: "snake_case"`, `ArchiveTaskInput` is `archive_task_input`; under `schemas: "snake_case"`, its validator is
  `archive_task_input_schema`. The parts are the PascalCase of the class name whatever `classes` says, so under
  `classes: "snake_case"` the entity `url` still has the filter type `UrlFilter`.
- **What stays as written.** Names you write yourself are never changed: attributes, actions, relationships, checks,
  policies, surface exposures and enum values. Neither are a barrel's namespace names (`domain.sales.billing`), which
  are identifiers, nor Mesh's own tables (`mesh_outbox`).
- **Columns keep their keys.** `columns` changes only the name in the database. The record, the inputs and filters, and
  the generated schema's keys keep the member's name, so `publishedAt` is still `post.publishedAt` in your code. A raw
  query (`query` from `#mesh`) sees the database's names: `select published_at from posts`.

Two names a style makes one are refused as if you had written them so: two files with one path are `mesh_emit_path`, two
columns with one name `mesh_schema_duplicate_column`, two classes with one name in a module `mesh_name_duplicate_entity`.

Changing a target on a project that already runs renames what the database or the outbox holds. `tables` and `columns`
rename SQL tables and columns, which `mesh db push` sees as a drop and an add. `classes` changes FQNs, which the outbox
stores as event names and the handler progress table as handler keys; map the old names with `events.renamed` and
`renamed-from` (see [Events](./events.md)).

## src/context.ts

Declare the shape of an action's second argument once, by adding to `ActionContext`. This is a type declaration, not a global caller: each call still passes its own context.

```ts "src/context.ts"
import "@meshfw/runtime";

declare module "@meshfw/runtime" {
  interface ActionContext {
    actor: { id: string };
  }
}

export const alice = { id: "00000000-0000-4000-8000-000000000001" };
```

Two keys are reserved: `actor`, which policies read, and `system`, an optional boolean the application sets on a call it makes on its own behalf (see [internal writes](./using-your-domain.md#internal-writes)). They are the only keys Mesh reads. An extension states which keys it reads, and a key clash, between two extensions or with a key Mesh reads (`actor`, `system`), is a build error. The starter exports Alice for its demo. Your program supplies its own caller; [Using your domain](./using-your-domain.md#the-action-context) explains optional keys, tenants and the `actor` key Mesh reads.

## Choosing the database

Mesh does not read anything about your database from an entity file; the project configuration names the adapter. Two are shipped.

**SQLite** is what the quick start and the tutorial use. It needs no server, and the file is yours. Only the adapter import and the `data` line change when you switch databases:

```ts "mesh.config.ts (excerpt)"
data: sqlite({ file: "todo.db" }),
```

**Postgres** reads a URL. There is no default: if the variable is unset, the first call that needs the database throws rather than guessing (`mesh build` does not need it).

```ts "mesh.config.ts"
import { defineConfig } from "@meshfw/runtime";
import { postgres } from "@meshfw/data-postgres";

export default defineConfig({
  domain: "src/domain",
  output: ".mesh",
  data: postgres({ url: process.env.DATABASE_URL }),
});
```

Nothing in Mesh creates a Postgres server or a database for you. Create the database, then bring the schema to it with `mesh db push` (see [Migrations](./command-line.md#migrations); `mesh migrate` is not built for Postgres yet). Give the project a database of its own: `mesh db push` refuses a `public` schema that holds tables, views or sequences the project does not declare.

What differs from SQLite on Postgres:

- **Transactions** run at `SERIALIZABLE`, one at a time per data layer (several processes give you concurrency), and wait at most 5 seconds for any one lock. Two processes that conflict get a retryable `DatabaseBusyError` (see [Using your domain](./using-your-domain.md)); Mesh never re-runs your call for you.
- **A statement that fails aborts the transaction**, even when your code catches the error: the call then rejects, and nothing it wrote is kept. On SQLite a caught failure leaves the transaction usable.
- **Sort order** is SQLite's: nulls first ascending and last descending, text compared byte by byte, so a test on SQLite predicts the order in production.
- **Long transactions that publish** hold delivery back: a handler or subscription waits for every transaction that published before it to end. A commit in another process wakes the deliverer at once (Postgres's `LISTEN`/`NOTIFY`); the bus's poll stays, for a wake-up that is missed.

SQLite in its in-memory mode is what tests use. See [Testing](./testing.md).

If your entity file uses something your adapter cannot do, the build fails and names the declaration. It never falls back to doing it in memory.

## Seams

A seam is a place in every generated action where your application may run code: `beforeTransaction` (before the transaction opens, for the call that opens it; throw to refuse the call), `afterWrite` (inside the transaction, right after each row is written; a throw rolls back the whole call) and `afterCommit` (once, after the outermost transaction commits; not called on rollback; a throw there does not fail the call, which has committed, and is reported with `console.error`). List them under `seams`; `connect()` reads them from this file, so the build, your application and your tests configure them in one place. In a test, pass the same object to `bind(dataLayer, { seams })`.

`seams` is an object, here and in `bind`. A seam that needs generated code (`#mesh`, `#mesh/domain/...`) imports it inside its body (`const { Invoice } = await import("#mesh/domain/billing")`); a type-only import (`import type`) may stay at the top. The build lists the modules loaded while it imports this file and refuses any module under the output folder with `mesh_config_load`, whose message says the config imports `#mesh` directly or through a file it imports, and whose fix is the import inside the function; the same message applies when a `#mesh` specifier fails to resolve. The check sees only what runs while the config loads. Why: `.mesh/` is built from the config, so a config that loads `#mesh` at its top level fails to resolve it on a fresh checkout or silently loads a stale tree.

```ts "mesh.config.ts (excerpt)"
seams: {
  afterCommit({ changes }) {
    for (const change of changes) console.log("committed", change.entity, change.action);
  },
},
```

[Using your domain](./using-your-domain.md#seams) lists what each seam receives.

## Events

A project that declares an event configures it under `events`. `bus` is required in such a project; the other fields are optional:

```ts "mesh.config.ts (excerpt)"
import { localBus } from "@meshfw/bus-local";

events: {
  bus: localBus(),
  load: () => import("./src/events.ts"),
  keep: "all",
  requires: ["replay"],
},
```

| Field | What it is |
|:--|:--|
| `bus` | The event bus that delivers events to handlers and subscriptions, such as `localBus()`. There is no default: a project that declares an event and sets no bus fails the build |
| `load` | A function that imports the events module, which exports the handlers, the `metadata` function and the handlers' `context`. `connect()` calls it; the build never does, so the module may import `#mesh` at its top |
| `keep` | How long the outbox keeps a row: `"until-delivered"`, the default, deletes a row once every reader has passed it; `"all"` keeps every row, for an application that reads its history; `{ days: 30 }` deletes a row once every reader has passed it and it is at least 30 days old, `days` a whole number from 1 to 100000; `{ default: "until-delivered", events: { "audit.Viewed": "all" } }` gives an event its own rule, each a rule of the three forms, `default` for every other event, and then a read that takes such an event from below rows deleted above a kept one fails with `mesh_outbox_deleted` (see [How long rows are kept](./events.md#how-long-rows-are-kept)). Only the deliverer deletes, by its own `keep`, from its next claim, so a deploy that drops `"all"` deletes the delivered history at its first deletion pass. With a bus that declares `multi-process` the `keep` in force is recorded in the database and moves back only through `mesh events keep until-delivered`, and a period or a rule per event is refused: the recorded `keep` is one of the two strings |
| `requires` | The capabilities the application needs, from the bus's list (`ordered-delivery`, `replay`, `subscribe`, `dead-letters`, `multi-process`) and the data adapter's. One the configured adapters lack fails the build with `mesh_config_capability`, naming the adapter that lacks it |
| `renamed` | The events whose declaration moved or was renamed, as `{ "<former FQN>": "<the event now>" }`, such as `{ "billing.InvoicePaid": "finance.InvoicePaid" }`. A row the outbox stored under the former FQN is read as the declared event. A key is written in full and is no event the project declares; a value names a declared event and may be shortened to its last segments, `"InvoicePaid"`, while they pick one. See [Moving or renaming an event](./events.md#moving-or-renaming-an-event) |

To deliver from several processes at once, configure a bus that declares `multi-process` and, to make the build check it, list it in `requires`:

```ts "mesh.config.ts (excerpt)"
events: {
  bus: localBus({ processes: "many" }),
  requires: ["multi-process"],
  load: () => import("./src/events.ts"),
},
```

[Events](./events.md#delivering-from-several-processes) says what changes.

The build checks the section: a project that declares an event with no `bus`, a `bus` that is not an event-bus descriptor (a manifest naming the adapter and its capabilities from the closed list, and a `create` function), a `requires` entry that is no capability, a `renamed` that is not an object of names, whose key is a declared event or whose value names no declared event or more than one, a non-empty `renamed` in a project that declares no event, any other field, a `keep` that is neither `"until-delivered"`, `"all"` nor `{ days }` with a whole number of days from 1 to 100000 (and no other field) nor `{ default, events }` whose `default` and every rule of `events` is one of those, a key of `keep.events` that names no declared event, more than one, or the same event as another key (a key may be shortened, or be a former FQN of `renamed`), a period or a rule per event on a bus that declares `multi-process`, or a `load` that is not a function fails it with `mesh_config_events`, each problem reported. `bind(layer, { events })` checks `keep` the same way, and, when the domain declares an event, `renamed` and the names of `keep.events` too, and throws the first of those problems as `EventsConfigError`. The build reads the bus's manifest and never starts it. [Events](./events.md) explains the outbox, the bus, handlers and the events module.

## Enabling extensions

An extension adds to Mesh through declared points: the tags an entity file may use, transforms and verifiers, emitted files, expression functions, field types, `mesh` subcommands and named run-time behaviour. Extensions are listed here explicitly, each one a call that returns an extension:

```ts "mesh.config.ts (excerpt)"
extensions: [audit()],
```

Nothing is discovered by scanning `node_modules`, so nothing changes under you. A project-local extension goes in `src/extensions/` and is listed the same way. Authorization is not an extension: `policies` is a section of the entity file, and an entity with no `policies` section forbids every action it has.

## Environment

Read environment variables explicitly in `mesh.config.ts`, as the Postgres example does with `process.env.DATABASE_URL`. For a local Postgres database:

```bash
export DATABASE_URL="postgres://localhost:5432/todo_app"
createdb todo_app
```

Mesh has no `.env` loader of its own and does not read `tsconfig.json` to configure the project. Supply the same configuration and environment to the build and to your application; keep credentials out of version control.

## Next

- [Command line](./command-line.md) — every command, the build guard and migrations.
- [Using your domain](./using-your-domain.md) — connecting and passing a context.
- [Events](./events.md) — declaring events, `publish` and the outbox.
- [Testing](./testing.md) — binding a database in memory instead of connecting.
