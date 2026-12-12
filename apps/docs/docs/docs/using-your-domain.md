---
title: "Using your domain"
description: "The generated functions, the action context, filters, sort, paging, load, the error classes and Mesh.can."
---

# Using your domain

::: callout warning "Not released"
Mesh is not released yet. These pages describe what Mesh will be.
:::

An action is one named operation on an entity, and in Mesh it is an ordinary TypeScript function: a method of the entity you import. A command line, a worker, a cron job and an HTTP handler all call the same method with the same two arguments. There is no server, no route and no request object.

Every call has the same shape:

```ts "src/main.ts (excerpt)"
const todo = await Todo.create({ title: "Buy milk", list: list.id }, { actor });
```

**The input, and the action context.** The input is always required. The context is a plain object too, and it is required as soon as your project has declared a required key on it: `@meshfw/runtime` exports an empty `ActionContext` interface, your project adds its keys, and while every key you declare is optional the parameter is optional too. A call with no context at all compiles exactly when a call with one does.

## Where the entities come from

`mesh build` writes the generated code into `.mesh/`, and your `package.json` maps three import specifiers to it. Each module of your domain has its own: the entities in `src/domain/todo/` come from `#mesh/domain/todo`, those in `src/domain/billing/` from `#mesh/domain/billing`, and those at the domain root from `#mesh/domain`. Import an entity by name and you get two things under that name: the **entity value**, an object whose methods are the entity's actions (`Todo.create`, `Todo.complete`, `Todo.read`), and the record type. `#mesh` holds only what belongs to the whole project: `connect`, `disconnect`, `bind`, `transaction`, `tables` and the `Binding` and `Privileged` types, and `query` with its types when the data adapter supports [raw SQL](#raw-sql-queries) ([ADR-0087](../architecture/decisions/0087-raw-sql-escape-hatch.md)).

```ts "src/main.ts (excerpt)"
import { connect, disconnect } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
```

Nothing in the generated code is global to the project. Two entities with the same name in two folders are two modules, and you import the one you mean from its own folder (`work.List` from `#mesh/domain/work`, `school.List` from `#mesh/domain/school`); see [Project structure](./project-structure.md#generated-code). A call also goes to one place, the *binding in scope*: the one opened by `connect()`, or the one of the `run` or `transaction` you are inside ([Testing](./testing.md)).

## Connect once

`#mesh` exports `connect()` and `disconnect()`. `connect()` opens the data layer your `mesh.config.ts` configures; there is nothing to pass, and the same configuration drives the build, so the connection and the schema cannot disagree.

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";

await connect();
// ... the program
await disconnect();
```

In a project that declares an event, `connect()` also starts delivering events, and the process becomes the database's one deliverer; a script, the command line or a web tier beside a worker connects with `connect({ deliver: false })`, which writes events and delivers none (see [Events](./events.md#running-the-deliverer)).

An application connects once at start-up. Calling an action before `connect`, or after `disconnect`, throws `FrameworkError`: that is a mistake in the program, not a caller's mistake, so it is not reported as a rejected input.

In a test you do not connect at all. You bind a data layer, and run your calls inside the binding. See [Testing](./testing.md).

## The action context

The second argument says who is calling, and carries whatever else the call needs. It is one flat object, and it is a plain argument on every call rather than a global, which is what makes "run this as somebody else" one line:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
import { alice, bob } from "./context";

await connect();

const aliceList = await List.create({ name: "Alice's errands" }, { actor: alice });
const bobList = await List.create({ name: "Bob's errands" }, { actor: bob });

await Todo.create({ title: "Buy milk", list: aliceList.id }, { actor: alice });
await Todo.create({ title: "Buy bread", list: bobList.id }, { actor: bob });

await disconnect();
```

You decide what goes in it. Declare the type once, by adding to Mesh's `ActionContext` interface, and every generated function is typed from that declaration:

```ts "src/context.ts"
import "@meshfw/runtime";

declare module "@meshfw/runtime" {
  interface ActionContext {
    actor: { id: string; role: "admin" | "member" };
    tenantId: string;
    locale?: string;
  }
}

export const alice = { id: "00000000-0000-4000-8000-000000000001", role: "member" as const };
```

Two keys are reserved. **`actor`** is what the `authorize-if` checks in your policies are given. **`system`** marks a call the application makes on its own behalf, and is covered under [internal writes](#internal-writes). Every other key is yours. A tenant, a locale, a request id: name them, and both your TypeScript and your entity files can use them:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { List } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();
await List.create({ name: "Groceries" }, { actor: alice, tenantId: "t1", locale: "en-GB" });
await disconnect();
```

An extension that needs a key of its own states which one it reads, and two extensions claiming the same key is a build error. Optionality is yours as well: declare `actor: User | null` and anonymous callers type-check. Declare nothing at all and the context is an empty object, and in your rules `actor` is `unknown` — which is Mesh saying it has nothing for you to compare it against.

Inside an entity file, `&name` reads a member of the record; `self.x` is also legal and means the same as `&x`. Functions receive the whole record as `self`, the caller's object as `input`, the caller as `actor`, and everything else as `context`. `context` is what you declared above, and it does not carry `actor` again — the caller is `actor`, and only `actor`. A computed field's body is the exception: `Mesh.privileged(E).read(input)` may be called with no context and computes the fields it loads with none, so in that body `actor` may be `undefined` and every key of `context` is optional — check them before you read them (the lead's ruling D9, pending the operator's review). Here a tenant-scoped policy reads the record's own tenant and the call's (a policy sees the stored record, so on a create it would read the tenant the caller sends, `input.tenantId`):

```mx "src/domain/todo/todo.mesh.mx"
entity :Todo table="todos"
  attributes
    uuid :id primary-key
    string :title
    uuid :tenantId

  policies
    policy :sameTenant types=[:read, :update, :destroy]
      authorize-if=({ context }) => &tenantId === context.tenantId
```

## Signatures

| Action | Method | Input | Returns |
|:--|:--|:--|:--|
| create | `Todo.create(input, context)` | the accepted fields | `Todo` |
| read, from `auto` | `Todo.read(input, context)` | `{ filter?, sort?, limit?, offset?, load? }` | `Todo[]` |
| read named `pending` | `Todo.pending(input, context)` | the same | `Todo[]` |
| update | `Todo.complete(input, context)` | `{ id, ...accepted }` | `Todo` |
| destroy | `Todo.destroy(input, context)` | `{ id }` | `void` |

A method is named as the action is declared. An action generated by `auto` is named after its type, so the auto read is `Todo.read` and the auto destroy is `Todo.destroy`. An action that answers a command with `on=` and no name is named after the command (`update on=PayInvoice` is `Invoice.payInvoice`); code that holds the command rather than the entity calls `dispatch(new PayInvoice({ ... }), context)` from `#mesh`, which runs that action and joins the running transaction ([Events: Running a command](./events.md#running-a-command)). `Mesh.checkPolicies` and `Mesh.can` take an action function such as `Todo.complete` and ask whether a call would be allowed, covered under [asking instead of calling](#asking-instead-of-calling).

**One `input` section describes the whole input.** A member line such as `&title` takes a declared field; a typed line such as `uuid :customerId` declares an argument that is not stored as sent. A read's caller sends these beside `filter`, `sort` and the rest:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { Invoice } from "#mesh/domain/billing";
import { alice } from "./context";

await connect();

for (const invoice of await Invoice.forCustomer({ customerId: "…", sort: ["-dueOn"] }, { actor: alice })) {
  console.log(invoice.number);
}

await disconnect();
```

The same name twice in an `input` section is a build error, including a member reference and a typed argument with that name.

A read returns an array even when the filter can match one row. There is no separate "read one" function: `limit: 1` returns an array of zero or one.

### Create

The input has exactly the fields in the action's `input` section. With the tutorial's `todo.mesh.mx`, `Todo.create` takes `title` and `list`:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

const list = await List.create({ name: "Groceries" }, { actor: alice });
const todo = await Todo.create({ title: "Buy milk", list: list.id }, { actor: alice });

console.log(todo.id, todo.insertedAt);

await disconnect();
```

Two calls that do not compile, against that `todo.mesh.mx`:

| Call | Why |
|:--|:--|
| `Todo.create({ title, list, done: true }, …)` | `done` is not in `input`, so it is not on the input type |
| `Todo.create({ title: "Buy milk" }, …)` | `list` is missing; a create needs every input member that is required and has no default |

An unknown field is an error at run time, not a field dropped. If a call gets past the type checker anyway, the generated validator rejects it.

### Relationship input and record fields

`belongs-to :list entity=List` generates the `listId` column and its foreign key. The record type keeps `listId: string`, and loading the relationship gives you `list: List`. The input type is different: `&list` takes `list: List["id"]`, so the caller sends the related record's id, not the record itself.

The same rule makes `customerId` on an Invoice record. These key-column names are generated TypeScript surface: the entity file names `&list` or `&customer`, never the generated column. To compare a related id inside a file, write `&customer.id`; Mesh compares the key without a join. A typed input argument named `customerId`, as in `forCustomer` above, is separate from that column.

### Update

`{ id, ...accepted }`. The id is separate, so an action that accepts nothing still reads well:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

await Todo.complete({ id: "00000000-0000-4000-8000-0000000000aa" }, { actor: alice });

await disconnect();
```

**One statement or two.** A create is always one `INSERT`. An update is a read followed by a write: the action reads the row under the write lock, runs the checks on it, applies the steps, and writes the result, all in one transaction. Because a transaction holds the lock until it commits, two callers cannot both pass a check on the same stored row, which is what makes the [`lock` step](./entities.md#a-version-number-that-refuses-a-stale-update) safe: it compares the caller's version with the locked row. A destroy reads the row only when its checks or steps can see it (a `lock` is one of its steps, so a locked destroy always reads it); `Todo.rename` is one read and one write, and a destroy with no `validate` or `do` is one `DELETE`. `mesh explain` prints which one an action is.

### Destroy

`{ id }`, returning `void`. A destroy that accepts fields takes them after the id. If you need the row back, read it first.

Omitting an optional input field and passing it as `undefined` both mean "not provided". `null` is accepted only for an attribute or an argument declared `nullable`.

## Filters, sort and paging

A read's input is plain data: a field name, an operator and a value.

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

const list = await List.create({ name: "Groceries" }, { actor: alice });
const mine = await Todo.read({ filter: { listId: { eq: list.id } } }, { actor: alice });
console.log(mine.map((todo) => todo.title));

await disconnect();
```

| Operator | Matches |
|:--|:--|
| `eq`, `ne` | Equal, not equal |
| `lt`, `lte`, `gt`, `gte` | Ordered comparisons |
| `in` | One of a list of values |
| `nil` | Null, or `nil: false` for not null. Every operator is lowercase |

Filters combine with `and` and `or`:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

const list = await List.create({ name: "Groceries" }, { actor: alice });
const page = await Todo.read(
  {
    filter: { and: [{ listId: { eq: list.id } }, { done: { eq: false } }] },
    sort: ["-insertedAt"],
    limit: 20,
    offset: 0,
  },
  { actor: alice },
);

console.log(page.map((todo) => todo.title));

await disconnect();
```

`sort` in a call is a list of strings. The entity file uses member references: `asc &dueOn` there is `"dueOn"` here, and `desc &insertedAt` is `"-insertedAt"`. Enum values are atoms in the file and strings at run time: `values=[:draft, :sent]` gives TypeScript `"draft" | "sent"`, and `&status === :sent` compares the record's status with `"sent"`. `limit` and `offset` page the result. When the entity's `actions` line declares `max-limit=` ([Entities](./entities.md#actions)), a `limit` above it fails with `InvalidInputError` (code `too_big` at `limit`), and a read with no `limit` returns at most that many rows. This holds for your own code too: a step, a helper or an action of another entity that calls `Todo.read({})` gets at most the cap, so code that must see every row passes a `limit` and pages, or reads through `Mesh.privileged`, which is not capped.

A filter is a value, not a string, so a field that does not exist is a type error rather than a query that quietly returns nothing. The entity's own filter, the caller's filter and the policies are all combined before the query leaves the process.

A filter and a sort may also name a computed field whose body translates to SQL, as if it were a stored attribute. If Todo had `date :dueOn nullable` (the tutorial's last section suggests adding one) and `boolean :overdue() { return !&done && &dueOn < %.today }`, `Todo.read({ filter: { overdue: { eq: true } }, sort: ["-overdue"] })` inlines the body into the query, so the rows are those for which the field, if loaded, would satisfy the comparison, with the same operators and the same null rules. A computed field Mesh runs in memory (`label`), and a rollup, cannot be named there: the read fails with a `FrameworkError` before any query (on a list, `A filter by todo.List#todoCount is not available: todoCount is a rollup, which a caller's filter and sort cannot name; a read's own filter= and sort can`). A rollup you load counts only the records your read policies admit, while a rollup in a query counts all of them, so the two would not agree; a read's own `filter=` and `sort` in the entity file may use one, since there the entity's author decides.

## Loading relationships and computed fields

Anything derived is computed only when you name it in `load`:

```ts "src/main.ts"
import { connect, disconnect } from "#mesh";
import { Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

const todos = await Todo.pending({ load: ["label"] }, { actor: alice });
for (const todo of todos) console.log(todo.label);

await disconnect();
```

`load` takes relationship names (`load: ["list"]`) and computed names (`load: ["label"]` on a todo, `load: ["todoCount"]` on a list). Reading one that was not loaded is a **type error**, not `undefined`, and a load that cannot be served at run time is an error, never silently skipped.
A loaded `has-many` comes back in primary-key order of the records it lists, also through a link entity, which is creation order for the keys Mesh generates (UUIDv7 and integers). The type follows the names as written in the call, so pass the list itself: `load` is required whenever it names something, and a list that Mesh cannot read as a tuple (a widened `string[]`) types as loading nothing. A list that is one of several (`flag ? ["label"] : []`, or a variable of a union-of-tuples type) gives a union of results, one per possible list, so you read `label` only after narrowing (`"label" in row`). The reads that `Mesh.privileged` gives take the same `load`, typed the same way: `Mesh.privileged(Task).read({ filter, load: ["derivedState"] })` reads the computed field inside the check's transaction.

What you load runs the read policies of the entity it reaches, with your context: a relationship whose entity's read policies do not admit you comes back empty, never as an error. A `has-many` is `[]`, a `belongs-to` or `has-one` is `null`, a `count` is `0` and the other rollups are `null`. Through a link entity (`has-many :courses entity=Course through=Enrollment`), the link's read policies and the listed entity's must both admit you. A rollup is counted only when every entity its path reaches admits you, a link entity included: `sum :catalogValue of=&lines.product.price` is `null` for a caller who may read the lines but not the products. So the type of a loaded `belongs-to` is `T | null` even when the relationship is required: `todo.list?.name`. The same holds for a write's `load=` step and for a read nested in an action, `Todo.read(...)` called from a step. Through `Mesh.privileged` no policy runs, and the type of a required `belongs-to` stays `T`. Neither does a computed field's body: it is the entity's own rule, worked out the same whoever asks, so what it reads through a relationship is every related record, as through `Mesh.privileged`, and its value is shown to everyone who may read the record. On a list, `count :todoCount of=&todos` counts the todos you may read, while a body that returns `&todos.length` counts every todo: write a body to return only what each caller who may read the record may see.

Three things meet in `load`, and they are not one thing:

- A **relationship** runs in the query, as a join or a second query.
- A **rollup** (`count`, `sum`) always runs in SQL, so a read's own `filter` and `sort` and a read policy can use it (`filter=() => &todoCount > 0`); a caller's `filter` and `sort` cannot, since what a caller loads of it counts only the records its read policies admit.
- A **computed field with a body** runs in SQL when its expression can be translated, and in memory when it cannot. `label` concatenates a string, so it is computed after the rows load, one extra pass. Only a translated one can be named in a caller's `filter` and `sort`. `mesh explain` says which one a field is.

## Errors

Every action throws on failure. All five classes come from `@meshfw/runtime`, extend `MeshError` and carry a `code`, a `category` and a `retryable` boolean, which says whether the same call may succeed if repeated unchanged; it is set on each error, and the class gives the default. A program can switch on the code without importing the class. Every code Mesh raises is lowercase: `mesh_`, then its category, then what went wrong (`mesh_database_busy` is in category `database`), so a program can also switch on `category`, or on a code's prefix. A code with no `mesh_` prefix is a validation issue code, the `code` of one entry of `InvalidInputError.issues`, whether Mesh declared it (`too_short`, `expected_version`) or you did in a `check`.

| Class | `code` | Default `retryable` | Thrown when |
|:--|:--|:--|:--|
| `InvalidInputError` | `mesh_input_invalid` | `false` | The input does not fit the action, or a `check` failed |
| `NotFoundError` | `mesh_record_not_found` | `false` | The row the call names does not exist, or is not visible to this actor |
| `ForbiddenError` | `mesh_access_forbidden` | `false` | A policy denied the call, no policy covers the action, or none of the policies that cover it applies (each one's `when` was false). Names the `entity`, the `action` and the `policies`, says which of the three in `reason` (`failed`, `not-covered` or `not-applied`), and carries a `breakdown` of the checks that ran |
| `FrameworkError` | one code per kind of mistake | `false` | A mistake in the program, its configuration or an adapter, never invalid caller input. Its code says which: `mesh_usage_not_connected` (an action called before `connect` and outside any `run` or `transaction`), `mesh_query_unavailable` (a load or a filter that cannot be served), `mesh_authored_invalid_result` (a check's `message=` function that throws or does not return non-blank text), `mesh_config_invalid_option`, `mesh_schema_missing` and the others the language spec's error catalogue lists |
| `DatabaseBusyError` | `mesh_database_busy` | `true` | Another connection held a lock (SQLite: the write lock, and a transaction was still blocked after 5 seconds of retries, or schema preparation met a lock; once the database is open it does not wait, the open's switch to WAL does. Postgres: a row or table lock for 5 seconds), the database could not serialize the transaction with a concurrent one (Postgres `40001`), or the connection was lost. A commit whose connection was lost has `retryable: false`, since it may have committed. Names the `file` and the wait in `waitedMs`, and why in `reason` (`"locked"` for every case SQLite raises; a server database may also report `"lock-timeout"`, `"serialization"`, `"deadlock"` or `"connection"`) with the server's error code in `sqlstate` (`null` on SQLite). |

Events add classes of their own, listed with their `retryable` values under [Events](./events.md#failures-and-retries): `readEvents` throws `EventsDeletedError`, `CursorAheadError` and `EventUndeclaredError`, none retryable; delivery throws `EventsConfigError`, `HandlerOptionError`, `DelivererLostError` and `HandlerStoppedError`, none retryable, and `DelivererTakenError` and `SubscriptionOverflowError`, both retryable. A project handler of `@meshfw/event-sourcing` adds `HandlerHistoryError`, not retryable (see [Event sourcing](./event-sourcing.md#errors)).

`InvalidInputError.issues` holds every failure it collected, one entry each. An entry has a `label` (the label you gave the `check`), the `code` and `message` you wrote (the text of the `message=`, or the string its function returned), the `details` the check returned (or `null`), a `path` into the input, and, when the failure came from a rule you declared, the file, line and column of the declaration that carried it. A broken line rule (`min`, `max` or `match` on an attribute, argument, event field or command field line) gives an entry with no label, Mesh's standard code and message (`too_short`, "must be at least 1 character"; the table is in [Entities](./entities.md)), or the `code=` and `message=` written on that line, and the position of that line. A value of the wrong type or a missing field gives an entry with no label, no code and no position, and the validator's message. A read's `limit` above the entity's `max-limit=` gives an entry with no label, the code `too_big`, the message "must be at most N" and the position of `max-limit`. The code you declared is on the issue rather than on the error because several checks can fail in one call, and one code on the error could only name one of them.

```ts "src/main.ts"
import { InvalidInputError } from "@meshfw/runtime";
import { connect, disconnect } from "#mesh";
import { Todo, List } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

try {
  const list = await List.create({ name: "Groceries" }, { actor: alice });
  const todo = await Todo.create({ title: "Buy milk", list: list.id }, { actor: alice });
  await Todo.complete({ id: todo.id }, { actor: alice });
  await Todo.complete({ id: todo.id }, { actor: alice });
} catch (error) {
  if (!(error instanceof InvalidInputError)) throw error;
  for (const issue of error.issues) {
    console.log(issue.label, issue.code, issue.message);
    if (issue.source) console.log(issue.source.file, issue.source.line, issue.source.column);
  }
} finally {
  await disconnect();
}
```

```text
notDoneYet already_done this todo is already complete
src/domain/todo/todo.mesh.mx 27 9
```

That first line is one entry of `error.issues`: the check's label, the code the check declared, and its message. The second is the position of the `check` that produced it, in the file you wrote. `error.code` is `mesh_input_invalid`.

A caught error has type `unknown` in strict TypeScript, so narrow it before reading `issues`.

## Several actions in one transaction

Actions that call other actions do it inside the entity file, by calling the other entity's value ([Entities: calling other actions](./entities.md#calling-other-actions)), for the root writing its own parts. An effect across aggregates is a [service](./services.md): an operation that lists the entities it reaches, takes a typed input, runs its own fail-closed policies and calls each entity's actions in one transaction (`Lists.retire({ list }, context)`); an effect that may happen later is a `publish` and a listener. Your application can still use `transaction` when a method must answer with more than a record, for one caller's needs, as below. `transaction` opens a transaction, or joins the one that is running, and runs the function you give it inside. The function gets nothing, and neither does the call take a context: you call the entities you imported, and each call passes its own.

```ts "src/main.ts"
import { Mesh } from "meshfw";
import { connect, disconnect, transaction } from "#mesh";
import { List, Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

const list = await List.create({ name: "Groceries" }, { actor: alice });

const todo = await transaction(async () => {
  const open = await Mesh.privileged(Todo).read({ filter: { and: [{ listId: { eq: list.id } }, { done: { eq: false } }] } });
  if (open.length >= 20) throw new Error("this list already has 20 open todos");
  return Todo.create({ title: "Buy milk", list: list.id }, { actor: alice });
});

console.log(todo.id);

await disconnect();
```

Every call inside joins this transaction, and each still validates its input and runs its own policies. Nothing is inherited: a call carries the context you pass it and no other, so the transaction itself needs none. A function you declare elsewhere takes the context as a parameter, as Hyper's commands do (`attemptStart(input, context, binding)`), rather than finding it in scope. `Mesh.privileged(Todo)` is the reads of `Todo` without read policies: `Mesh.privileged(Todo).read(...)` and `Mesh.privileged(Todo).pending(...)` take the same `filter`, `sort`, `limit` and `load` as the entity's own reads and return what they return, but check nothing, so use it for the rule's view of stored data and never to answer a caller. A throw rolls back every call, and so does a failed call you catch: if an action you call fails, the whole transaction fails even when your code handles the error, so decide before you call, with a `Mesh.privileged` read or `Mesh.can`. An action that calls `transaction` while another is running joins it rather than opening a second one.

A test uses the `transaction` of its own binding, and the `transaction` you import from `#mesh` uses the binding in scope, or the one `connect()` opened: see [Testing](./testing.md).

## Internal writes

Some writes are not a person's: a timer that expires leases, the bootstrap that creates the first user, an action another action calls. The context has a reserved key for them, **`system`**. Your application sets it, never a caller's input:

```ts "src/sweeper.ts"
import { connect, disconnect } from "#mesh";
import { Todo } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();

// A timer acts for the system. The actor is still the person whose record this is.
const open = await Todo.read({ filter: { done: { eq: false } } }, { actor: alice, system: true });
for (const todo of open) {
  await Todo.rename({ id: todo.id, title: `${todo.title} (stale)` }, { actor: alice, system: true });
}

await disconnect();
```

Mesh does nothing with `system` by itself: no policy is skipped. A policy admits an internal write by testing the key with `Mesh.isSystem(context)`, a function of `Mesh` that is true only when `context.system` is the boolean `true`:

```text "src/domain/work/completion.mesh.mx (excerpt)"
import { Mesh } from "meshfw"

policy :recordedByCascade types=[:create]
  authorize-if=({ actor, context }) => hasRole(actor, ["owner"]) || Mesh.isSystem(context)
```

An action that only another action should call carries a policy like this one. A nested call carries the context its caller passes it: a `run` step writes `Completion.record(input, { ...context, system: true })` to act for the system, and the person stays the `actor`, so a record written by a cascade still names who caused it. Treat `system` as you treat any flag in your own context: it is as trustworthy as the code that builds the context.

## Raw SQL queries

Some questions a read cannot ask: a recursive walk up a tree, a window function, a database function Mesh has no name for. For those, `#mesh` exports **`query`**, a template tag that runs one read-only SQL statement you write by hand and resolves with its rows ([ADR-0087](../architecture/decisions/0087-raw-sql-escape-hatch.md)). It is exported when your data adapter supports raw SQL (it declares the `raw-sql` capability, as `@meshfw/data-sqlite` does; `@meshfw/data-postgres` does not yet); with an adapter that does not, `#mesh` has no `query` and your code does not compile.

```ts "src/reports.ts"
import { z } from "zod";
import { query } from "#mesh";

const Oldest = z.object({ id: z.string(), title: z.string(), listId: z.string() });

/** The `perList` oldest open todos of every list: a window function, which a read cannot express. */
export async function oldestOpen(perList: number) {
  return query.as(Oldest)`
    select id, title, "listId" from (
      select id, title, "listId", row_number() over (partition by "listId" order by "insertedAt") as n
      from todos
      where done = ${false}
    )
    where n <= ${perList}`;
}
```

**Every `${…}` is a bound value**, never SQL text: `${false}` and `${perList}` above are parameters, and there is no way to splice a string into the statement. A value is a string, a finite number, a `bigint` within signed 64 bits, a boolean, a valid `Date` or `null`; anything else (`undefined`, `NaN`, an invalid `Date`, an array, an object) is refused with a `FrameworkError`, never bound as `NULL`. The adapter converts what the database stores differently: on SQLite a boolean is bound as `1` or `0` and a `Date` as its milliseconds. `query("select 1")`, called as a plain function, is refused too. To pass a list, pass it as JSON text and read it in SQL (on SQLite, `json_each(${JSON.stringify(ids)})`).

**One read-only statement.** The statement starts with `select`, `with` or `values`; anything else (an `insert`, a `pragma`, a `commit`, a leading comment) is refused before it reaches the database, and a statement that would write anyway (`with x as (…) delete from …`) is refused by the database. Text after the first statement's `;` is refused, and so is a parameter written in the text (`?`, `:name`, `$1`) or a `${…}` inside quotes, where it would not be bound.

**Rows come back as stored**: plain, frozen objects keyed by the column names the statement gives, with the values the database holds, not your entity's types. On SQLite a `date`, `datetime` or `timestamp` is an integer of milliseconds and a `boolean` is `0` or `1`. An integer beyond 2^53 comes back as a `bigint`, so nothing is rounded. Every column needs its own name: `select t.id, l.id …` is refused, since a row keeps one value per name; write `l.id as "listId"`. Without a schema the rows are typed `readonly Readonly<Record<string, unknown>>[]`; ``query.as(schema)`…` `` validates each row with a Standard Schema (a Zod object, for example) and types the result, and a row that does not match rejects with a `FrameworkError` naming its index and the schema's messages.

**Where it runs.** Like `transaction`, `query` uses the binding in scope, else the one `connect()` opened. Inside a running transaction (an action, a `transaction`, a handler's `process` body) it joins it and sees its uncommitted rows; outside one it opens its own. A raw query that fails, refused or rejected by the database, fails the running transaction even when your code catches the error, as a failed action call does. An entity file cannot import `#mesh`, so a rule reaches a raw query through a helper it imports: a check, a step, a `set` value or a write policy may call one. A computed field and a read policy may not: a call made while one is evaluated throws a `FrameworkError` naming it, as a `Mesh.privileged` read does. Inside a `Mesh.can` or `Mesh.checkPolicies` question it runs as a read and fails nothing outside the question.

```ts "src/domain/work/work.helpers.ts (excerpt)"
import { query } from "#mesh";

/** True when `task` is `newParent` or one of its ancestors: a move under it would make a cycle. */
export async function underItself(task: string, newParent: string | null): Promise<boolean> {
  if (newParent === null) return false;
  const rows = await query`
    with recursive up(id) as (
      select ${newParent}
      union
      select t."parentId" from tasks t join up on t.id = up.id
    )
    select 1 as hit from up where id = ${task} limit 1`;
  return rows.length > 0;
}
```

The entity file calls it as it calls any helper: `check :noCycle that=async ({ input }) => !(await underItself(&id, input.parent)) code="task.cycle" message="a task cannot move under its own descendant"`. The query runs inside the action's transaction, after the row was locked, so it sees what the transaction has written so far.

**Read policies do not apply.** A raw query reads what its SQL selects, as a `Mesh.privileged` read does. Use it for a rule's view of stored data and in server code, never to hand rows to a caller who may not read them.

**Names are stored names.** You write the database's names, which the entity file decides: the table is the entity's `table=` value, else its name in snake_case; a column is named exactly like its attribute (`insertedAt`, quoted in SQL because of its capital letter); a `belongs-to :list` is stored in the column `listId`. Renaming an attribute breaks a raw query at run time, not at build. Mesh's own tables (`mesh_outbox` and the others whose names start with `mesh_`) can be read, but they are not a stable interface. And SQL is specific to one database: a statement written for SQLite may need rewriting on Postgres.

Its limits, each a consequence of the above:

- The template's escapes are JavaScript's, so a backslash reaches SQL only when you write it doubled (`like '%\\_%' escape '\\'`); an escape JavaScript cannot read, such as `\x`, is refused.
- Call `query` inside a function, never at a helper's top level: a helper an entity file imports is loaded while `#mesh` is still being evaluated, so `query` is not initialised there yet.
- On SQLite a raw query runs synchronously on the one connection: a runaway statement (a recursive walk that never ends, a cross join of large tables) blocks the whole process, and there is no timeout. A recursive walk uses `union`, not `union all`, so that it ends even when the stored rows already hold a cycle.

## Seams

A **seam** is a place in every generated action where your application may run code. There are three, and each takes plain data:

| Seam | Runs | Receives | May |
|:--|:--|:--|:--|
| `beforeTransaction` | Before the transaction opens, for the call that opens it | `{ entity, action, input, context }` | Throw to refuse the call: nothing is written |
| `afterWrite` | Inside the transaction, right after each row is written, before any `run [after=:write]` step | `db` and `{ entity, action, before, after, input, context }` | Write through `db`; a throw rolls back the whole call |
| `afterCommit` | Once, after the outermost transaction commits | `{ changes }`, every row written, in order, each `{ entity, action, before, after }` | Observe or log what committed; it is not called when the call rolls back. It is not the way to run an effect after commit: that is a `publish` plus a listener |

Register them under `seams` in `mesh.config.ts`, and pass the same object to `bind` in a test. A seam that uses the generated code imports `#mesh` inside its body, because the build loads `mesh.config.ts` before it generates `#mesh`.

```ts "mesh.config.ts"
import { defineConfig } from "@meshfw/runtime";
import { sqlite } from "@meshfw/data-sqlite";

export default defineConfig({
  domain: "src/domain",
  output: ".mesh",
  data: sqlite({ file: "todo.db" }),
  seams: {
    beforeTransaction({ entity, action }) {
      console.log("about to run", entity, action);
    },
    afterWrite(_db, { entity, action, before, after }) {
      console.log("wrote", entity, action, before, after);
    },
    afterCommit({ changes }) {
      for (const change of changes) console.log("committed", change.entity, change.action);
    },
  },
});
```

`entity` is the entity's fully qualified name: the folders of its module as written, a dot, and its name (`work.Review`, `sales.billing.Invoice`; an entity at the domain root is just `Review`). `action` is the action's name as written in the entity file (`accept`). `input` is the call's validated input and `context` its context (`{}` when the call passed none). A seam sees only plain data, never the read handle, the data layer or a function of your entity files.

In `afterWrite`, `db` is the transaction's data operations, only the four that work on one row by key (`insert`, `selectByKey`, `updateByKey`, `deleteByKey`, with the tables exported as `tables` from `#mesh`, imported inside the seam, as below), so a seam can write a row of its own, such as an audit row for each write, without calling an action. (It is not the place for Hyper's idempotency record, which holds a command's whole result and is written in the application `transaction` after the action returns.) A write through `db` runs no seams and is not a change in `afterCommit`. Domain events do not go through a seam: an action raises one with `publish`, which writes it to the outbox in the same transaction, and the event bus the configuration names delivers it after commit, to handlers and live subscriptions (see [Events](./events.md#delivering-events)). How long the outbox keeps a row is the application's setting; by default a row is deleted once every reader has passed it. `before` is the row as it was, or `null` for a create; `after` is the row as written, or `null` for a destroy. A destroy's `before` is never `null`: while an `afterWrite` or `afterCommit` seam is registered, a destroy reads the locked row first, even when nothing in its body could see it, so the seam gets the row that was deleted (with none registered the delete is one statement by key, as before, and so is one whose policies read the record, when they translate to SQL and the data adapter declares `policy-guards` (SQLite does): the statement checks them itself). A read runs no seam.

```ts "src/seams.ts (excerpt)"
import type { Seams } from "@meshfw/runtime";

export const seams: Seams = {
  async afterWrite(db, { entity, action, after }) {
    const { tables } = await import("#mesh");
    await db.insert(tables.write_log, { type: `${entity}#${action}`, payload: after });
  },
};
```

```ts "mesh.config.ts (excerpt)"
import { seams } from "./src/seams.ts";

export default defineConfig({ /* domain, output, data */ seams });
```

The build checks for `#mesh` imports that run while it loads `mesh.config.ts`; an import inside a function is not checked, and is the one to use. One that runs while the config loads, at the top of `mesh.config.ts` or of a file it imports, fails the build with `mesh_config_load` (see [Configuration](./configuration.md)).

What a throw does:

- In `beforeTransaction`, the call rejects with your error before any transaction opens: nothing is written.
- In `afterWrite`, the whole outermost transaction rolls back and the call rejects with your error, as a failed call inside a transaction does (when the throw is in a call that another action made and caught, the outermost call rejects with a `FrameworkError` whose `cause` is your error). That includes the rows written by the calls the action made to other entities, and by seams through `db`.
- In `afterCommit`, nothing is undone: the data is committed and the call resolves with its result. Mesh reports the error with `console.error`, naming the seam, and does not retry. Put anything that must not be lost in the transaction (an `afterWrite` that writes through `db`), not here. The call waits for `afterCommit` before it resolves, so a slow seam delays the call, and `disconnect()`, which waits for calls in flight.

The policies run before the seams that a denial would skip. A policy check that reads only the caller and the input runs before `beforeTransaction`, so a call it denies runs no seam: nothing is written. A check that reads the record runs inside the transaction, before the row is written, so a call it denies has run `beforeTransaction` and runs neither `afterWrite` nor `afterCommit`.

A call that another action makes to an entity runs the seams for its own writes, with the context that call was given, so a `commandId` or `caller` you put in the context reaches every seam call as long as each nested call passes it on. Such a call joins the caller's transaction, so it has no "before the transaction": `beforeTransaction` runs only for the call that opens the transaction, a call you make at top level, and `afterCommit` runs once for the transaction as a whole, with the changes of the outer action and of every call nested in it, in the order the rows were written. `transaction(fn)` is such a transaction too: `afterCommit` runs once when it commits, with every change made inside it, and the actions you call there are joined, so none of them runs `beforeTransaction`. If it rolls back, or writes nothing, `afterCommit` does not run. `mesh explain <entity> <action>` lists where the three seams run in an action's plan. Each binding (each `bind` call) tracks the changes made through its own seams, so a call through a second binding on the same layer, made inside the first binding's transaction, is not in the first binding's `afterCommit`. A seam receives deeply frozen copies of the input, `before` and `after` (a date in them is read-only), so it cannot change what Mesh writes or what another seam sees. The context is the application's own: a seam gets a frozen copy of its top level (it cannot swap `actor` or `commandId` for what runs next), and what it holds, such as a logger, a class instance or a buffer, is passed as the same objects, never copied and never frozen.

## Asking instead of calling

`Mesh.checkPolicies(Todo.complete, input, context)` takes the action function first and then the arguments of the call you are asking about. It resolves to `{ allowed, breakdown }` and changes nothing. `Mesh.can(Todo.complete, input, context)` is the shortcut for the yes or no: it resolves to `true` exactly when `Mesh.checkPolicies` for the same arguments resolves with `allowed` `true`. The name is `checkPolicies`, not `authorize`, because in Pundit, CanCanCan and Laravel `authorize` throws when the caller is denied, so `await Mesh.authorize(...)` written as a guard would look like one and let every call through; `checkPolicies` says it returns a result. Mesh recognises the action function in a registry it keeps itself, so the function carries nothing extra. A question asked more than 32 deep, each inside a policy of the one before, rejects with a `FrameworkError`. A question runs the call's own checks in the call's order and writes nothing; where it may be asked, and how it joins a transaction, is in [permission questions](../architecture/in-depth/action-lifecycle.md#permission-questions).

```ts "src/main.ts"
import { Mesh } from "meshfw";
import { connect, disconnect } from "#mesh";
import { Todo, List } from "#mesh/domain/todo";
import { alice, bob } from "./context";

await connect();

const list = await List.create({ name: "Groceries" }, { actor: alice });
const todo = await Todo.create({ title: "Buy milk", list: list.id }, { actor: alice });

const answer = await Mesh.checkPolicies(Todo.complete, { id: todo.id }, { actor: bob });
console.log(answer.allowed);
console.log(answer.breakdown);
console.log(await Mesh.can(Todo.complete, { id: todo.id }, { actor: bob }));

await disconnect();
```

```text
false
[
  {
    policy: "owner",
    kind: "authorize-if",
    check: "({ actor }) => &list.ownerId === actor.id",
    result: false,
    decisive: true,
  },
]
false
```

`breakdown` is a list, one entry per check that ran: `{ policy, kind, check, result, decisive }`. `policy` is the name of the policy that carried the check, `kind` is `authorize-if`, `forbid-if` or `when`, `check` is the function as written, `result` is whether it held (`true`, `false`, or `null` when the answer was unknown, which fails closed), and `decisive` marks the checks that decided the answer. Only the checks that ran are listed: a check the call never reached, because an earlier one already denied it or because its policy's `when` was false, is not in the list. A check written as plain code that returns anything but `true` or `false` counts as unknown. A `ForbiddenError` carries the same list. It is data, so a test can assert on it. Prefer it to asserting on an error class: `Mesh.checkPolicies` is where the reason is. A denied caller is told forbidden on every write, including one that runs as one statement, where the policy check compiles into an expression that raises, each data adapter supplying it ([ADR-0046](../architecture/decisions/0046-denied-atomic-write-outcome.md), option B; built for a destroy, not yet for an update). Asked about such a destroy, `Mesh.checkPolicies` reads the row and runs the policies in memory, so its breakdown is the one the call's `ForbiddenError` carries. The call itself takes the same read path when a value a check compares with a column is one the column cannot hold, such as a number for a `uuid` owner, since SQL would convert it where memory does not.

**What the check means for a read.** A read's policies usually read the stored row, and that makes them part of the query rather than a per-row decision, so there is no row for the check to rule on: `Mesh.can(Todo.pending, {}, { actor: bob })` answers whether the read is allowed at all, which for the tutorial's todo it is. What Bob does not get is Alice's rows — `Todo.pending({}, { actor: bob })` returns an empty array, not an error. The denials worth asking about are the ones on an action that writes, or a read policy that cannot be folded into the query; use `Mesh.checkPolicies` there, and assert on the empty result for a read.

## From a command line

An [oclif command](https://oclif.io/docs/args) can call the same action. This excerpt assumes the tutorial's domain and demo Alice; in a real tool, obtain the actor from your trusted sign-in flow, not a user-supplied id. oclif owns argument parsing and command registration, not Mesh.

```ts "src/commands/list/create.ts (excerpt)"
import { Args, Command } from "@oclif/core";
import { connect, disconnect } from "#mesh";
import { List } from "#mesh/domain/todo";
import { alice } from "../../context";

export default class CreateList extends Command {
  static args = { name: Args.string({ required: true }) };

  async run() {
    const { args } = await this.parse(CreateList);
    await connect();
    try {
      this.log(JSON.stringify(await List.create({ name: args.name }, { actor: alice })));
    } finally {
      await disconnect();
    }
  }
}
```

## Over HTTP

An [Elysia handler](https://elysiajs.com/essential/handler) calls an action and maps its errors to HTTP responses. This excerpt uses your own `requireActor(request)` helper to authenticate the request; it must not trust an actor sent in the body. Connect once when the server starts and disconnect when it shuts down, not after each request.

```ts "src/http.ts (excerpt)"
import { Elysia, t } from "elysia";
import { InvalidInputError, ForbiddenError } from "@meshfw/runtime";
import { connect } from "#mesh";
import { List } from "#mesh/domain/todo";
import { requireActor } from "./auth";

await connect();
const app = new Elysia().post("/lists", async ({ body, request, status }) => {
  const actor = await requireActor(request);
  try {
    return await List.create(body, { actor });
  } catch (error) {
    if (error instanceof InvalidInputError) return status(400, { code: error.code });
    if (error instanceof ForbiddenError) return status(403, { code: error.code });
    throw error;
  }
}, { body: t.Object({ name: t.String() }) });
// Your server entry point starts app and closes the connection on shutdown.
```

The [error classes](#errors) stay the same: `mesh_input_invalid` is a bad request, `mesh_access_forbidden` is a denied call. A route that names an existing row should map `NotFoundError` to 404, whether the row is missing or invisible. Keep policy breakdowns and source positions in server-side diagnostics rather than exposing them to strangers; unexpected errors belong in your server's error handler.

## Over a Unix socket

`@meshfw/jsonrpc` serves your domain to other processes on the same machine: [JSON-RPC 2.0](https://www.jsonrpc.org/specification), one message per line, over a Unix socket. You hand `serve` a table of methods (plain data, one entry per method name), a function that builds each call's context and, if you want, the binding the calls run in. The package reads the requests, calls your methods and writes the answers; what a method does and how your errors read on the wire stay in your code.

```ts "src/rpc.ts"
import { codes, RpcError, serve } from "@meshfw/jsonrpc";
import { ForbiddenError, InvalidInputError, NotFoundError } from "@meshfw/runtime";
import { z } from "zod";
import { connect, disconnect } from "#mesh";
import { List } from "#mesh/domain/todo";
import { alice } from "./context";

await connect();
const server = await serve({
  socket: "/run/todo/todo.sock",
  methods: {
    "list.create": { params: z.object({ name: z.string() }), run: (params, context) => List.create(params, context) },
  },
  // Anyone who can open the socket file can call every method. This daemon serves one local user.
  context: () => ({ actor: alice }),
  error(error) {
    if (error instanceof RpcError) return { code: error.code, message: error.message, data: error.data };
    if (error instanceof InvalidInputError) return { code: codes.invalidParams, message: error.code };
    if (error instanceof ForbiddenError) return { code: -32001, message: error.code };
    if (error instanceof NotFoundError) return { code: -32002, message: error.code };
    throw error;
  },
});

process.on("SIGTERM", async () => {
  // Both wait for the calls still running, with no deadline of their own: give them ten seconds.
  await Promise.race([server.close().then(() => disconnect()), Bun.sleep(10_000)]);
  process.exit(0);
});
```

A client writes one request per line and reads one answer per line:

```text
{"jsonrpc":"2.0","id":1,"method":"list.create","params":{"name":"Groceries"}}
{"jsonrpc":"2.0","id":1,"result":{"id":"0199…","name":"Groceries",…}}
```

Each request goes through the same steps:

1. If the method's entry has `params`, a [Standard Schema](https://standardschema.dev) validator such as a zod schema, the request's `params` must pass it, and `run` receives the validator's output, typed as that output. A failure is answered `-32602` before anything else runs. Without `params`, `run` receives the object as sent, typed `Readonly<Record<string, unknown>>`. The example's schema gives `params` the type `List.create` takes; the action still checks its input itself.
2. `context(call, params)` builds the context, once per request.
3. `run(params, context, call)` is called, and what it returns, or what its promise resolves with, is the answer (`undefined` is sent as `null`). Pass `binding: bind(layer)` and steps 2 and 3 run inside its `run`, on that data layer instead of the one `connect()` opened.
4. Whatever steps 2 and 3 throw goes to your `error` function, together with the package's own `-32601` and `-32602`, which arrive as `RpcError`s. It returns the error object the client receives, so one function decides how every failure reads. JSON-RPC leaves the codes from `-32000` to `-32099` to the server; the example uses two of them. An error the function rethrows, as the example does for the ones it does not know, is answered `-32603` and passed to `log`. Without an `error` function, an `RpcError` is sent as it is and anything else is answered `-32603`, its details logged and never sent.

The type of each entry's `params` reaches its `run` when the table is written inside `serve`'s options, as in the example. A table built apart and typed `MethodTable<Context>` takes any entry, and every `run` in it receives `Readonly<Record<string, unknown>>`.

A [surface](./surfaces.md) gives you the table instead of writing it: `surfaceMethods(surface)` makes one method per action line of the surface's manifest, named `<exposed name>.<action>`, each calling the action with the request's `params` as its input and your context, and returning only the fields the surface lets leave ([Serving a surface](./surfaces.md#serving-a-surface)).

```ts "src/public-rpc.ts"
import { serve, surfaceMethods } from "@meshfw/jsonrpc";
import { connect } from "#mesh";
import { surface } from "#mesh/surfaces/public";
import { alice } from "./context";

await connect();
await serve({ socket: "/run/todo/public.sock", methods: surfaceMethods(surface), context: () => ({ actor: alice }) });
```

The package answers these itself:

| Code | When |
|---|---|
| `-32700` | A line that is not JSON, is not UTF-8, or is longer than `maxLineBytes` (8 MiB unless you set it). The answer's `id` is `null`, and the connection stays open. |
| `-32600` | A batch (an array of requests, which is not supported), or a request without `"jsonrpc": "2.0"`, without a string `method`, or with an `id` that is neither a string nor a finite number. |
| `-32601` | A method the table does not have. Only the table's own keys are methods, so `toString` is not one. |
| `-32602` | `params` that is not an object, or that fails the method's schema. `data.issues` lists each failure with its `message` and its `path`. |
| `-32603` | A result that has no JSON form (a `BigInt`, a cycle), and any failure that step 4 does not turn into another code. |

Each goes out with JSON-RPC's message for it ("Parse error", "Invalid Request", "Method not found", "Invalid params", "Internal error"). A protocol that names these errors differently sets its own with `messages`, one per code: `messages: { [codes.parseError]: "parse_error" }`. The `-32601` and `-32602` errors that reach your `error` function carry the same messages.

What else to know:

- Requests on one connection run at the same time, and each is answered when it finishes, so answers can arrive out of order: match them by `id`. A client may open several connections.
- A client may shut down its writing side after its last request, as `nc -U` and `socat` do: it still gets every answer, and the server closes the connection once the last one is written.
- A request with no `id` is a notification: it runs and gets no answer, even when it fails. `call.connection.notify(method, params)` sends your own notification to the client that made the call; `call.connection.closed` says whether that client is still connected.
- `call.connection.onClose(listener)` runs the listener once when either side closes, with `closed` already true. A listener added after close runs immediately; the returned function unsubscribes it. A thrown error or rejected promise goes to `log` (by default `console.error`) without stopping the other listeners. Use it to release a client's subscriptions, rather than polling `closed`.
- `call.connection.close()` closes just that connection, idempotently: `closed` becomes true immediately and no more requests start. Previously queued bytes drain before the socket ends, so send a final notification **before** closing if your protocol defines one. A call still validating never reaches its context factory; a call still building context never reaches `run`. Work already in `run` keeps running, but its result is discarded without an error response; this close does not wait for it. The byte drain has no deadline: a client that never reads can keep its socket and queued bytes open indefinitely. It affects every request and subscription sharing the connection, not just the call that requested it.
- `server.close()` stops accepting connections, closes the open ones and removes the socket file, then resolves once the calls still running have finished. It has no deadline: a call that never settles keeps it waiting, so give it one yourself, as the example does. A call that has not reached `run` when `close()` begins never runs. Disconnect after it.
- The socket file is created with mode `0600`, so only the user the server runs as can connect; `mode: 0o660` lets the file's group in too. Some systems ignore a socket file's permissions, so put it in a directory that only the users allowed to call it can enter as well.
- One path, one server. At start, a socket file left by a server that is gone is replaced. A socket another server is listening on, or a file that is not a socket, makes `serve` reject with `FrameworkError` and is left as it is. If a server's socket file is deleted while it runs and a second server takes the path, the first one's `close()` removes the second one's file.
- The package writes nothing to standard output, which stays free for your process. Unexpected failures go to `log`, which defaults to `console.error`.

## In a web app

[SolidStart server functions](https://docs.solidjs.com/solid-start/reference/server/use-server) make the server boundary explicit, which is why this example uses SolidStart; any framework works, because your domain is a module of functions.

```ts "src/domain-actions.ts (excerpt)"
export async function addList(name: string) {
  "use server";
  const { List } = await import("#mesh/domain/todo");
  const { InvalidInputError, ForbiddenError } = await import("@meshfw/runtime");
  const { requireActor } = await import("./auth");
  const actor = await requireActor();
  try {
    return { data: await List.create({ name }, { actor }) };
  } catch (error) {
    if (error instanceof InvalidInputError) return { error: { code: error.code } };
    if (error instanceof ForbiddenError) return { error: { code: error.code } };
    throw error;
  }
}
```

The function returns only an error code for invalid input or a denied call, keeping policy breakdowns and source positions out of the browser response; unexpected errors belong in your server's error handler.

Your server start-up connects once, and your `requireActor()` helper reads the authenticated server session. Keep both the database access and actor lookup on the server: the browser sends input, never a trusted context. These excerpts show calls, not ready-made Mesh integrations; framework setup, authentication and response handling belong to your application.

## Next

- [Testing](./testing.md) — binding a database in memory.
- [Entities](./entities.md) — the declarations behind these functions, and [what `self` holds](./entities.md#what-self-holds).
- [Events](./events.md) — what `publish` writes, `published()` and `readEvents`, and `dispatch`, which runs the action a command's `on=` names.
- [Command line](./command-line.md) — `mesh explain Todo complete`, which prints the plan a call follows.