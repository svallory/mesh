// Mesh's one case-conversion library (rulings D79, D80; bead mesh-5zyz): how a name splits into words, and each of the
// five styles. The defaults must reproduce the rules they replace exactly, so the last group compares the library with
// the three functions it replaced (`classNameOf`, `camelNameOf` of ruling D75, and the front end's `snakeCase` for
// default tables) over every name of a seeded random corpus.
import { describe, expect, test } from "bun:test";
import { CASE_STYLES, camelCase, isIdentifier, kebabCase, pascalCase, screamingSnakeCase, snakeCase, toCase, words } from "../src/model/casing.ts";

describe("words", () => {
  test.each([
    // Separators: any run of characters that is neither a letter nor a digit, dropped.
    ["invoice_line", ["invoice", "line"]],
    ["invoice-line", ["invoice", "line"]],
    ["invoice line", ["invoice", "line"]],
    ["__invoice__line__", ["invoice", "line"]],
    ["a.b/c", ["a", "b", "c"]],
    // Humps: a capital after a lowercase letter or a digit starts a word.
    ["invoiceLine", ["invoice", "Line"]],
    ["InvoiceLine", ["Invoice", "Line"]],
    ["RegExp", ["Reg", "Exp"]],
    // Acronyms: a run of capitals is one word, but its last capital starts the next word when a lowercase letter follows.
    ["URL", ["URL"]],
    ["HTTPRequest", ["HTTP", "Request"]],
    ["URLImport", ["URL", "Import"]],
    ["SendURL", ["Send", "URL"]],
    ["SendURLNow", ["Send", "URL", "Now"]],
    ["ABc", ["A", "Bc"]],
    ["URLs", ["UR", "Ls"]],
    // Digits join the word before them; a capital after a digit starts a word, a lowercase letter does not.
    ["V2Task", ["V2", "Task"]],
    ["HTTP2Server", ["HTTP2", "Server"]],
    ["A1", ["A1"]],
    ["Todo2", ["Todo2"]],
    ["v2task", ["v2task"]],
    ["1st", ["1st"]],
    ["_1stItem", ["1st", "Item"]],
    ["URL_list", ["URL", "list"]],
    ["SCREAMING_NAME", ["SCREAMING", "NAME"]],
    // Letters outside ASCII split as their case says.
    ["éclairÉtude", ["éclair", "Étude"]],
    // No letter or digit: no word.
    ["", []],
    ["__", []],
  ])("%s", (name, expected) => {
    expect(words(name)).toEqual(expected);
  });
});

describe("the five styles", () => {
  // name, camel, Pascal, snake, kebab, SCREAMING
  const table: [string, string, string, string, string, string][] = [
    ["invoice_line", "invoiceLine", "InvoiceLine", "invoice_line", "invoice-line", "INVOICE_LINE"],
    ["InvoiceLine", "invoiceLine", "InvoiceLine", "invoice_line", "invoice-line", "INVOICE_LINE"],
    ["invoice-line", "invoiceLine", "InvoiceLine", "invoice_line", "invoice-line", "INVOICE_LINE"],
    ["URL", "url", "URL", "url", "url", "URL"],
    ["HTTPRequest", "httpRequest", "HTTPRequest", "http_request", "http-request", "HTTP_REQUEST"],
    ["URLImport", "urlImport", "URLImport", "url_import", "url-import", "URL_IMPORT"],
    // camel and Pascal keep the inner capitals of a word after the first: an acronym there keeps its spelling.
    ["SendURL", "sendURL", "SendURL", "send_url", "send-url", "SEND_URL"],
    ["V2Task", "v2Task", "V2Task", "v2_task", "v2-task", "V2_TASK"],
    ["HTTP2Server", "http2Server", "HTTP2Server", "http2_server", "http2-server", "HTTP2_SERVER"],
    ["todo", "todo", "Todo", "todo", "todo", "TODO"],
    ["Task", "task", "Task", "task", "task", "TASK"],
    ["", "", "", "", "", ""],
  ];
  test("_1st", () => {
    expect(CASE_STYLES.map((style) => toCase("_1st", style))).toEqual(["1st", "1st", "1st", "1st", "1ST"]);
  });
  test.each(table)("%s", (name, camel, pascal, snake, kebab, screaming) => {
    expect([camelCase(name), pascalCase(name), snakeCase(name), kebabCase(name), screamingSnakeCase(name)]).toEqual([camel, pascal, snake, kebab, screaming]);
    expect(CASE_STYLES.map((style) => toCase(name, style))).toEqual([camel, pascal, snake, kebab, screaming]);
  });

  test("snake and kebab are stable: converting their output again changes nothing", () => {
    for (const [name] of table) {
      for (const convert of [snakeCase, kebabCase]) expect(convert(convert(name))).toBe(convert(name));
    }
  });

  test("SCREAMING_SNAKE is stable but for a word where a letter follows a digit, which a capital after a digit splits", () => {
    expect(screamingSnakeCase("INVOICE_LINE")).toBe("INVOICE_LINE");
    expect(screamingSnakeCase(screamingSnakeCase("HTTP2Server"))).toBe("HTTP2_SERVER");
    expect(screamingSnakeCase("1st")).toBe("1ST");
    expect(screamingSnakeCase("1ST")).toBe("1_ST");
  });

  test("every style splits a name into the same words", () => {
    for (const [name] of table) {
      const lowered = words(name).map((word) => word.toLowerCase());
      for (const style of CASE_STYLES) expect(words(toCase(name, style)).map((word) => word.toLowerCase()).join(" ")).toBe(
        // camel and Pascal join words without a separator, so `V2Task` reads back as one word only where a digit meets
        // a lowercase letter; none of the table's names does.
        lowered.join(" "));
    }
  });

  test("isIdentifier", () => {
    expect(["Todo", "todo", "a1", "InvoiceLine"].every(isIdentifier)).toBe(true);
    expect(["", "1st", "invoice_line", "invoice-line", "é"].some(isIdentifier)).toBe(false);
  });
});

describe("the defaults reproduce the rules they replace", () => {
  // The three functions as they were before the library (packages/compiler/src/model/class-name.ts and
  // front-end/build.ts on origin/main at 5ac2916b).
  const classNameOf = (name: string) => name.split("_").filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  const camelNameOf = (name: string) => {
    const run = /^\p{Lu}+/u.exec(name)?.[0] ?? "";
    const keep = run.length > 1 && /^\p{Ll}/u.test(name.slice(run.length)) ? run.length - 1 : run.length;
    return name.slice(0, keep).toLowerCase() + name.slice(keep);
  };
  const tableOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase();

  /** A seeded generator, so a failure names a name that fails again. */
  function* names(count: number): Generator<string> {
    let seed = 0x5eed;
    const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed);
    const first = "aAzZ_";
    const rest = "aAbBzZ019_";
    for (let i = 0; i < count; i++) {
      let name = first[next() % first.length]!;
      const length = next() % 10;
      for (let j = 0; j < length; j++) name += rest[next() % rest.length]!;
      yield name;
    }
  }

  test("PascalCase is classNameOf, camelCase of a class name is D75's file rule, snake_case of one is the default table", () => {
    const failures: string[] = [];
    for (const name of names(50_000)) {
      if (pascalCase(name) !== classNameOf(name)) failures.push(`Pascal ${name}`);
      const className = classNameOf(name);
      if (!isIdentifier(className)) continue;
      if (camelCase(className) !== camelNameOf(className)) failures.push(`camel ${className}`);
      if (snakeCase(className) !== tableOf(className)) failures.push(`snake ${className}`);
    }
    expect(failures.slice(0, 10)).toEqual([]);
  });
});
