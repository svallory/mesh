// Concept-typed members in a build (notes/architecture/concepts-design.md, sections 2, 5 and 6; ruling D36; concepts PR 2):
// a member or a field whose line head is a concept (`Money :total`) is one JSON value. These tests pin what the build says
// about such a member: no sort, filter or rollup over it, `set` literals checked against the concept's fields, a read
// inside it demoted to plain code, and commands matched by the concept's FQN. Projects live on disk (the scan reads
// directories), under ~/tmp/mesh-concepts/.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { buildModel } from "../src/front-end/build.ts";
import { buildDialect, conceptProject } from "./helpers.ts";

const D = "src/domain/";
const disposers: (() => void)[] = [];
beforeAll(() => buildDialect(), 60_000);
afterAll(() => disposers.forEach((dispose) => dispose()));

function build(files: Record<string, string>) {
  const made = conceptProject(files);
  disposers.push(made.dispose);
  return buildModel(made.project);
}
const said = (result: ReturnType<typeof buildModel>) =>
  result.diagnostics.map((d) => `${d.position.file.slice(D.length)}:${d.position.line}:${d.position.column} ${d.severity === "warning" ? "warning " : ""}${d.code} ${d.message}`);
const codes = (result: ReturnType<typeof buildModel>) =>
  result.diagnostics.filter((d) => d.code !== "mesh_command_unanswered").map((d) => `${d.position.file.slice(D.length)}:${d.position.line} ${d.code}`);

const MONEY = "concept :Money\n  string :currency match=/^[A-Z]{3}$/\n  integer :amount min=0\n";
const STATUS = "concept :Status\n  enum :state values=[:open, :closed]\n  Money :fee nullable\n";
const ONE = "concept :One\n  string :value\n";
const CONCEPTS = { [`${D}concepts/Money.mesh.mx`]: MONEY, [`${D}concepts/Status.mesh.mx`]: STATUS, [`${D}concepts/One.mesh.mx`]: ONE };
/** An Invoice holding `Money :total`, `Money :refund nullable` and `Status :status`, then `rest` (sections after `attributes`). */
const invoice = (rest = "  actions auto=[:read]\n") => `entity :Invoice
  attributes
    uuid :id primary-key
    integer :n
    Money :total
    Money :refund nullable
    Status :status
${rest}`;
const one = (files: Record<string, string>) => build({ ...CONCEPTS, ...files });

describe("a concept member is no column a query reads", () => {
  test("a read's sort by it is mesh_action_sort_type, naming the concept", () => {
    expect(said(one({ [`${D}billing/invoice.mesh.mx`]: invoice("  actions auto=[:read]\n    read :ordered\n      sort\n        asc &total\n") }))).toEqual([
      "billing/invoice.mesh.mx:11:12 mesh_action_sort_type &total is the concept Money, which a sort cannot use: it is stored as one JSON value",
    ]);
  });

  test("a read's filter reading it, or inside it, is mesh_action_filter_type, naming the concept (M10 does not translate it)", () => {
    for (const filter of ["() => &total === null", "() => &total.amount > 0", "() => &refund?.amount === 1"]) {
      const source = invoice(`  actions auto=[:read]\n    read :some filter=${filter}\n`);
      const diagnostics = one({ [`${D}billing/invoice.mesh.mx`]: source }).diagnostics.filter((d) => d.severity === "error");
      expect(diagnostics.map((d) => [d.code, d.message])).toEqual([[
        "mesh_action_filter_type",
        `${filter.includes("refund") ? "&refund" : "&total"} is the concept Money, which a filter cannot use: it is stored as one JSON value`,
      ]]);
    }
  });

  test("a read policy reading it is mesh_action_filter_type in the read policy's words; one reading inside it is plain, so mesh_expression_not_sql", () => {
    const policy = (check: string) => invoice(`  actions auto=[:read, :create]\n  policies\n    policy :mine types=[:read]\n      authorize-if=${check}\n    policy :writes types=[:create]\n      authorize-if=() => true\n`);
    const errors = (check: string) => one({ [`${D}billing/invoice.mesh.mx`]: policy(check) }).diagnostics.filter((d) => d.severity === "error").map((d) => [d.code, d.message]);
    expect(errors("() => &total !== null")).toEqual([[
      "mesh_action_filter_type", "&total is the concept Money, which a read policy cannot use: it is stored as one JSON value",
    ]]);
    // As a read inside a `json` member is: the expression checker demotes it first (ruling D36, OD7), and a plain function
    // where SQL is required is mesh_expression_not_sql.
    expect(errors("() => &total.amount > 0")).toEqual([[
      "mesh_expression_not_sql", "policy :mine authorize-if must run as SQL, since the policy covers read :read of billing.Invoice, and Mesh does not translate it (a member of a concept value)",
    ]]);
  });

  test("a read policy's forbid-if reading inside it is plain, so mesh_expression_not_sql", () => {
    const source = invoice("  actions auto=[:read, :create]\n  policies\n    policy :mine types=[:read]\n      forbid-if=() => &total.amount > 0\n      authorize-if=() => true\n    policy :writes types=[:create]\n      authorize-if=() => true\n");
    expect(one({ [`${D}billing/invoice.mesh.mx`]: source }).diagnostics.map((d) => d.code)).toEqual(["mesh_expression_plain", "mesh_expression_not_sql"]);
  });

  test("`on:load=&total` gives what it gives for a `json` member", () => {
    const loading = (head: string) => `entity :A\n  attributes\n    uuid :id primary-key\n    ${head} :total\n  actions auto=[:read] on:load=&total\n`;
    const concept = codes(one({ [`${D}a.mesh.mx`]: loading("Money") }));
    expect(concept).toEqual(codes(one({ [`${D}a.mesh.mx`]: loading("json") })));
    expect(concept.map((line) => line.split(" ")[1])).toEqual(["mesh_reference_unknown_action", "mesh_action_on_load"]);
  });

  test.each(["sum", "avg", "min", "max"])("a %s rollup of it is mesh_relationship_rollup_type, naming the concept", (fn) => {
    const line = "import { Invoice } from \"./invoice.mesh.mx\"\nentity :Line\n  attributes\n    uuid :id primary-key\n    Money :price\n  relationships\n    belongs-to :invoice entity=Invoice\n  actions auto=[:read]\n";
    const source = `import { Line } from "./line.mesh.mx"\n${invoice(`  relationships\n    has-many :lines entity=Line\n  computed\n    ${fn} :biggest of=&lines.price\n  actions auto=[:read]\n`)}`;
    const result = one({ [`${D}billing/invoice.mesh.mx`]: source, [`${D}billing/line.mesh.mx`]: line });
    expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([[
      "mesh_relationship_rollup_type", `${fn} needs ${fn === "sum" || fn === "avg" ? "a number" : "a number, date or datetime"}, &price is the concept Money`,
    ]]);
  });
});

describe("`set &total=<literal>` takes an object literal of exactly the concept's fields", () => {
  const setIn = (place: "do" | "always", value: string, member = "total") =>
    place === "do"
      ? invoice(`  actions auto=[:read]\n    update :change\n      do\n        set\n          &${member}=${value}\n`)
      : invoice(`  actions auto=[:read, :update]\n    always types=[:update]\n      do\n        set\n          &${member}=${value}\n`);
  const result = (place: "do" | "always", value: string, member?: string) => one({ [`${D}billing/invoice.mesh.mx`]: setIn(place, value, member) });

  // Every row runs in a `do` block; an `always` block's `set` goes through the same check (build.ts visits each
  // `always` block's `do`), so it keeps one legal and one refused row.
  describe("in a do block", () => {
    const place = "do" as const;
    test.each([
      ["the exact fields", "total", '{ currency: "EUR", amount: 0 }'],
      ["the exact fields in another order", "total", '{ amount: 3, currency: "EUR" }'],
      ["null on a nullable member", "refund", "null"],
      ["an enum field's value as an atom, with a nested concept", "status", '{ state: :open, fee: { currency: "EUR", amount: 1 } }'],
      ["a nested concept's null on its nullable field", "status", "{ state: :closed, fee: null }"],
      ["a function", "total", '() => ({ currency: "EUR", amount: 0 })'],
    ])("%s builds", (_, member, value) => {
      expect(said(result(place, value, member))).toEqual([]);
    });

    test.each([
      ["a missing field", "total", '{ currency: "EUR" }'],
      ["an extra field", "total", '{ currency: "EUR", amount: 0, note: "x" }'],
      ["a value of the wrong type", "total", '{ currency: "EUR", amount: "0" }'],
      ["a non-integer for an integer field", "total", '{ currency: "EUR", amount: 1.5 }'],
      ["null on a required member", "total", "null"],
      ["null for a required field", "total", "{ currency: null, amount: 0 }"],
      ["a scalar", "total", "1"],
      ["a list", "total", '["EUR", 0]'],
      ["an atom not among the enum's values", "status", "{ state: :gone, fee: null }"],
      ["a string for an enum field", "status", '{ state: "open", fee: null }'],
      ["a nested concept with a missing field", "status", '{ state: :open, fee: { currency: "EUR" } }'],
      ["an object for an enum field, shaped as its atom reads", "status", '{ state: { value: "open" }, fee: null }'],
      ["an atom for a nested concept", "status", "{ state: :open, fee: :none }"],
      ["an atom for the member", "total", ":total"],
    ])("%s is mesh_model_set_value at the member", (_, member, value) => {
      const diagnostics = result(place, value, member).diagnostics;
      expect(diagnostics.map((d) => d.code)).toEqual(["mesh_model_set_value"]);
      const fields = member === "status" ? "Status (state, fee)" : "Money (currency, amount)";
      expect(diagnostics[0]!.message).toBe(`\`&${member}=\` needs an object literal with exactly the fields of ${fields}${member === "refund" ? ", null" : ""}, or a function`);
    });
  });

  describe("in an always block", () => {
    test("the exact fields build", () => {
      expect(said(result("always", '{ currency: "EUR", amount: 0 }'))).toEqual([]);
    });
    test("a missing field is mesh_model_set_value at the member", () => {
      expect(result("always", '{ currency: "EUR" }').diagnostics.map((d) => [d.code, d.message])).toEqual([
        ["mesh_model_set_value", "`&total=` needs an object literal with exactly the fields of Money (currency, amount), or a function"],
      ]);
    });
  });

  test("a concept whose one field is named `value` takes `{ value: \"x\" }`, not the atom reading", () => {
    const source = `entity :Tag\n  attributes\n    uuid :id primary-key\n    One :label\n  actions auto=[:read]\n    update :rename\n      do\n        set\n          &label={ value: "x" }\n`;
    expect(said(one({ [`${D}tag.mesh.mx`]: source }))).toEqual([]);
    expect(codes(one({ [`${D}tag.mesh.mx`]: source.replace('{ value: "x" }', '"x"') }))).toEqual(["tag.mesh.mx:9 mesh_model_set_value"]);
    // The atom `:x` reads as `{ value: "x" }` too, but it is an atom, not an object literal.
    expect(codes(one({ [`${D}tag.mesh.mx`]: source.replace('{ value: "x" }', ":x") }))).toEqual(["tag.mesh.mx:9 mesh_model_set_value"]);
  });

  describe("a json field of the concept takes no atom, as a `json` member does", () => {
    const BOXES = {
      [`${D}concepts/Box.mesh.mx`]: "concept :Box\n  json :notes\n  integer :n\n",
      [`${D}concepts/Crate.mesh.mx`]: "concept :Crate\n  Box :box\n",
    };
    const set = (member: string, value: string) => one({
      ...BOXES,
      [`${D}store.mesh.mx`]: `entity :Store\n  attributes\n    uuid :id primary-key\n    Box :box\n    Crate :crate\n  actions auto=[:read]\n    update :u\n      do\n        set\n          &${member}=${value}\n`,
    });
    test.each([
      ["box", '{ notes: { a: ["x", 1] }, n: 1 }'],
      ["box", '{ notes: "x", n: 1 }'],
      ["crate", '{ box: { notes: { value: "x" }, n: 1 } }'],
    ])("`&%s=%s` builds", (member, value) => {
      expect(said(set(member, value))).toEqual([]);
    });
    test.each([
      ["box", "{ notes: :x, n: 1 }", "notes"],
      ["box", "{ notes: { a: [:x] }, n: 1 }", "notes"],
      ["crate", "{ box: { notes: :x, n: 1 } }", "box.notes"],
    ])("`&%s=%s` is mesh_model_set_value in the json member's words", (member, value, path) => {
      expect(said(set(member, value))).toEqual([`store.mesh.mx:10:10 mesh_model_set_value \`&${member}=\` is json at \`${path}\`, and an atom is not JSON: write a string`]);
    });
  });

  describe("a literal is never read as a function, whatever its concept's fields are named", () => {
    const REF = { [`${D}concepts/Ref.mesh.mx`]: "concept :Ref\n  string :source\n  integer :line\n", [`${D}concepts/Q.mesh.mx`]: "concept :Q\n  string :source\n  json :params\n  json :position\n" };
    const set = (member: string, value: string) => one({
      ...REF,
      [`${D}doc.mesh.mx`]: `entity :Doc\n  attributes\n    uuid :id primary-key\n    Ref :origin\n    Q :q\n    json :blob\n  actions auto=[:read]\n    update :u\n      do\n        set\n          &${member}=${value}\n`,
    });
    test("a field named `source` is checked as a field", () => {
      expect(said(set("origin", '{ source: "a.ts", line: 3 }'))).toEqual([]);
      expect(codes(set("origin", "{ source: 1, line: 3 }"))).toEqual(["doc.mesh.mx:11 mesh_model_set_value"]);
      expect(said(set("q", '{ source: "a", params: 2, position: null }'))).toEqual([]);
    });
    test("a literal with the keys of a function is mesh_model_set_value, on a concept and on a json member", () => {
      const message = (member: string) => `doc.mesh.mx:11:10 mesh_model_set_value \`&${member}=\` is a literal with the keys of a function (\`source\`, \`params\`, \`position\`): write it as a function`;
      expect(said(set("q", '{ source: "a", params: [], position: { line: 1 } }'))).toEqual([message("q")]);
      expect(said(set("blob", '{ source: "a", params: [], position: {} }'))).toEqual([message("blob")]);
    });
  });

  test("the concept may be in a file built after the entity's", () => {
    // `a.mesh.mx` sorts before `concepts/`, so its set literal is checked once the concept is built.
    const source = `entity :A\n  attributes\n    uuid :id primary-key\n    Money :m\n  actions auto=[:read]\n    update :u\n      do\n        set\n          &m={ currency: "EUR", amount: 0 }\n`;
    expect(said(one({ [`${D}a.mesh.mx`]: source }))).toEqual([]);
    expect(codes(one({ [`${D}a.mesh.mx`]: source.replace("amount: 0", "amount: -0.5") }))).toEqual(["a.mesh.mx:9 mesh_model_set_value"]);
  });
});

describe("an expression that reads inside a concept member runs as plain TypeScript", () => {
  const plain = (result: ReturnType<typeof buildModel>) => result.diagnostics.map((d) => `${d.severity} ${d.code} ${d.message}`);
  const PLAIN = "warning mesh_expression_plain this expression runs as plain TypeScript with JavaScript's rules for null, not Mesh's, because of a member of a concept value";

  test.each([
    ["a check", invoice("  actions auto=[:read]\n    update :change\n      validate\n        check :positive that=() => &total.amount > 0 code=\"p\" message=\"p\"\n")],
    ["a named check of a `checks` section", invoice("  checks\n    check :positive that=() => &total.amount > 0 code=\"p\" message=\"p\"\n  actions auto=[:read]\n    update :change\n      validate\n        check &positive\n")],
    ["a `when` line in `validate`", invoice("  actions auto=[:read]\n    update :change\n      validate\n        when=() => &total.amount > 0\n          check :ok that=() => &n > 0 code=\"o\" message=\"o\"\n")],
    ["a write policy", invoice("  actions auto=[:read, :update]\n  policies\n    policy :big types=[:update]\n      authorize-if=() => &total.amount > 0\n    policy :reads types=[:read]\n      authorize-if=() => true\n")],
    ["a write policy's forbid-if", invoice("  actions auto=[:read, :update]\n  policies\n    policy :big types=[:update]\n      forbid-if=() => &total.amount > 0\n      authorize-if=() => true\n    policy :reads types=[:read]\n      authorize-if=() => true\n")],
  ])("in %s: demoted, with the mesh_expression_plain warning naming the concept", (_, source) => {
    expect(plain(one({ [`${D}billing/invoice.mesh.mx`]: source }))).toEqual([PLAIN]);
  });

  test("comparing two concept values is demoted too", () => {
    const source = invoice("  actions auto=[:read]\n    update :change\n      validate\n        check :same that=() => &total === &refund code=\"s\" message=\"s\"\n");
    expect(plain(one({ [`${D}billing/invoice.mesh.mx`]: source }))).toEqual([
      "warning mesh_expression_plain this expression runs as plain TypeScript with JavaScript's rules for null, not Mesh's, because of a comparison of concept values",
    ]);
  });

  test("a read through a nullable concept member needs `?.`, which is then legal (and plain)", () => {
    const check = (that: string) => invoice(`  actions auto=[:read]\n    update :change\n      validate\n        check :c that=${that} code="c" message="c"\n`);
    expect(said(one({ [`${D}billing/invoice.mesh.mx`]: check("() => &refund.amount > 0") })).map((line) => line.split(" ").slice(1, 2).join(" ") + line.slice(line.indexOf(" ", line.indexOf(" ") + 1)))).toContain(
      "mesh_expression_nullable_access `.amount` is read through a value that may be null",
    );
    expect(plain(one({ [`${D}billing/invoice.mesh.mx`]: check("() => &refund?.amount > 0") }))).toEqual([PLAIN]);
  });

  test("a check that reads only scalar members stays translated, with no warning", () => {
    const source = invoice("  actions auto=[:read]\n    update :change\n      validate\n        check :c that=() => &n > 0 code=\"c\" message=\"c\"\n");
    expect(said(one({ [`${D}billing/invoice.mesh.mx`]: source }))).toEqual([]);
  });
});

describe("a command field of a concept is answered by an input of the same concept", () => {
  const PRICE = "concept :Price\n  Money :net\n";
  const command = (line: string) => `command :Charge\n  uuid :id\n  ${line}\n`;
  const answering = (member: string) => `import { Charge } from "./charge.mesh.mx"\n${invoice(`  actions auto=[:read]\n    update on=Charge\n      input\n        &${member}\n`)}`;
  const run = (commandLine: string, member: string, extra: Record<string, string> = {}) =>
    one({ [`${D}concepts/Price.mesh.mx`]: PRICE, [`${D}billing/charge.mesh.mx`]: command(commandLine), [`${D}billing/invoice.mesh.mx`]: answering(member), ...extra });

  test("the same concept builds; a nullable input admits a required field", () => {
    expect(codes(run("Money :total", "total"))).toEqual([]);
    expect(codes(run("Money :refund", "refund"))).toEqual([]);
  });

  test("another concept is mesh_command_input, the type printed with the concept's FQN", () => {
    const result = run("Price :total", "total");
    expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([[
      "mesh_command_input",
      "Command billing.Charge has the field `total` of the concept Price, which does not fit the input of billing.Invoice#charge of the concept Money",
    ]]);
  });

  test("a nullable command field for a required input is mesh_command_input", () => {
    expect(codes(run("Money :total nullable", "total"))).toEqual(["billing/invoice.mesh.mx:10 mesh_command_input"]);
  });

  test("a shadowing concept of the same name in another module is another concept", () => {
    // The command sits in `billing/`, whose own `concepts` folder shadows the root's Money; the invoice sits in `shop/`.
    const files = {
      [`${D}concepts/Price.mesh.mx`]: PRICE,
      [`${D}billing/concepts/Money.mesh.mx`]: MONEY,
      [`${D}billing/charge.mesh.mx`]: command("Money :total"),
      [`${D}shop/invoice.mesh.mx`]: `import { Charge } from "../billing/charge.mesh.mx"\n${invoice("  actions auto=[:read]\n    update on=Charge\n      input\n        &total\n")}`,
    };
    const result = one(files);
    expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([[
      "mesh_command_input",
      "Command billing.Charge has the field `total` of the concept billing.Money, which does not fit the input of shop.Invoice#charge of the concept Money",
    ]]);
  });
});

describe("names and the other places a concept member stands", () => {
  test("a concept member named like another member is mesh_name_duplicate_member; `__proto__` is mesh_name_attribute", () => {
    expect(codes(one({ [`${D}a.mesh.mx`]: "entity :A\n  attributes\n    uuid :id primary-key\n    integer :total\n    Money :total\n  actions auto=[:read]\n" }))).toEqual(["a.mesh.mx:5 mesh_name_duplicate_member"]);
    expect(codes(one({ [`${D}a.mesh.mx`]: "entity :A\n  attributes\n    uuid :id primary-key\n    Money :__proto__\n  actions auto=[:read]\n" }))).toEqual(["a.mesh.mx:4 mesh_name_attribute"]);
  });

  test("an event or command field of a concept follows the field name rules", () => {
    expect(codes(one({ [`${D}paid.mesh.mx`]: "event :Paid\n  integer :total\n  Money :total\n" }))).toEqual(["paid.mesh.mx:3 mesh_name_duplicate_member"]);
    expect(codes(one({ [`${D}paid.mesh.mx`]: "event :Paid\n  Money :constructor\n" }))).toEqual(["paid.mesh.mx:2 mesh_name_attribute"]);
    // Inside a concept, `constructor` is a field like any other (a plain object type has no constructor).
    expect(codes(one({ [`${D}concepts/Box.mesh.mx`]: "concept :Box\n  Money :constructor\n" }))).toEqual([]);
  });

  test("an update and a create take it as a member input; a has-many through a link that holds one builds", () => {
    const source = invoice("  actions auto=[:read]\n    create :open\n      input\n        &total\n        &status\n    update :retotal\n      input\n        &total\n");
    const result = one({ [`${D}billing/invoice.mesh.mx`]: source });
    expect(said(result)).toEqual([]);
    const files = {
      [`${D}a.mesh.mx`]: "import { Link } from \"./link.mesh.mx\"\nimport { B } from \"./b.mesh.mx\"\nentity :A\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :bs entity=B through=Link\n  actions auto=[:read]\n",
      [`${D}b.mesh.mx`]: "import { Link } from \"./link.mesh.mx\"\nentity :B\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :links entity=Link\n  actions auto=[:read]\n",
      [`${D}link.mesh.mx`]: "import { A } from \"./a.mesh.mx\"\nimport { B } from \"./b.mesh.mx\"\nentity :Link\n  attributes\n    uuid :id primary-key\n    Money :price\n  relationships\n    belongs-to :a entity=A\n    belongs-to :b entity=B\n  actions auto=[:read]\n",
    };
    expect(said(one(files))).toEqual([]);
  });

  test("a concept member is never a key: `primary-key` on a use is the contract's mesh_option_unknown", () => {
    expect(codes(one({ [`${D}a.mesh.mx`]: "entity :A\n  attributes\n    Money :id primary-key\n  actions auto=[:read]\n" }))).toContain("a.mesh.mx:3 mesh_option_unknown");
  });
});
