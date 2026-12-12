import type { CaseStyle } from "@meshfw/runtime";
export type { CaseStyle } from "@meshfw/runtime";

/**
 * Mesh's one case-conversion library (rulings D79, D80; bead mesh-5zyz). Every name Mesh generates or transforms goes
 * through `words` and one of the conversions below, so a name splits into the same words everywhere: a file name, a class,
 * a table and a column agree on where `HTTPRequest` or `invoice_line` breaks.
 *
 * It sits in `model/`, which both the front end and the TypeScript back end may import (`test/architecture.test.ts`); the
 * compiler's index exports it for the data adapters. `@meshfw/runtime` derives no generated name, so it does not import it;
 * it only declares the `CaseStyle` type that `mesh.config.ts` names.
 */

/** Every style, in the order a message lists them. */
export const CASE_STYLES = ["camelCase", "PascalCase", "snake_case", "kebab-case", "SCREAMING_SNAKE_CASE"] as const satisfies readonly CaseStyle[];

/**
 * The words of a name. Any run of characters that is neither a letter nor a digit separates two words and is dropped
 * (`invoice_line`, `invoice-line`, `__x`). Inside a run, a word ends:
 *
 * - before a capital that follows a lowercase letter or a digit: `invoiceLine` is `invoice` `Line`, `V2Task` is `V2`
 *   `Task`, `HTTP2Server` is `HTTP2` `Server`;
 * - before the last capital of a run of capitals that a lowercase letter follows, since that capital starts the next word:
 *   `HTTPRequest` is `HTTP` `Request`, `URLImport` is `URL` `Import`; a run with nothing lowercase after it is one word
 *   (`URL`, `SendURL` is `Send` `URL`).
 *
 * A digit never starts a word: it joins the word before it (`A1`, `Todo2`), and a lowercase letter after a digit stays in
 * the same word (`v2task`). Letters keep their case here; the conversions decide it.
 */
export function words(name: string): string[] {
  return name
    .split(/[^\p{L}\p{N}]+/u)
    .flatMap((chunk) =>
      chunk
        .replace(/([\p{Ll}\p{N}])(?=\p{Lu})/gu, "$1\0")
        .replace(/(\p{Lu})(?=\p{Lu}\p{Ll})/gu, "$1\0")
        .split("\0"),
    )
    .filter(Boolean);
}

const upperFirst = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * camelCase: the first word all lowercase, every other word with its first letter capitalised and the rest kept.
 * `URLImport` is `urlImport`, `HTTPRequest` is `httpRequest`, `invoice_line` is `invoiceLine`, `SendURL` is `sendURL`: a
 * capital inside a later word stays, so an acronym after the first word keeps its spelling. This is ruling D75's rule
 * for file names, which it reproduces exactly for any class name.
 */
export const camelCase = (name: string): string =>
  words(name).map((word, index) => (index === 0 ? word.toLowerCase() : upperFirst(word))).join("");

/**
 * PascalCase: every word with its first letter capitalised and the rest kept. `invoice_line` and `invoiceLine` are
 * `InvoiceLine`, `URL_list` is `URLList`, `todo` is `Todo`. This is how an entity, event or command name becomes its class
 * name (`notes/spec/names.md`). A name whose first word starts with a digit gives no identifier (`_1` is `1`): `isIdentifier`
 * says so.
 */
export const pascalCase = (name: string): string => words(name).map(upperFirst).join("");

/** snake_case: every word lowercase, joined by `_`. `InvoiceLine` is `invoice_line`, `HTTP2Server` is `http2_server`. */
export const snakeCase = (name: string): string => words(name).map((word) => word.toLowerCase()).join("_");

/** kebab-case: every word lowercase, joined by `-`. `InvoiceLine` is `invoice-line`, `URLImport` is `url-import`. */
export const kebabCase = (name: string): string => words(name).map((word) => word.toLowerCase()).join("-");

/**
 * SCREAMING_SNAKE_CASE: every word uppercase, joined by `_`. `InvoiceLine` is `INVOICE_LINE`. Not idempotent for a word
 * where a letter follows a digit: `1st` is `1ST`, which splits as `1` `ST` (rule 2 of `words`).
 */
export const screamingSnakeCase = (name: string): string => words(name).map((word) => word.toUpperCase()).join("_");

const CONVERSIONS: Readonly<Record<CaseStyle, (name: string) => string>> = {
  camelCase,
  PascalCase: pascalCase,
  snake_case: snakeCase,
  "kebab-case": kebabCase,
  SCREAMING_SNAKE_CASE: screamingSnakeCase,
};

/** `name` in `style`. */
export const toCase = (name: string, style: CaseStyle): string => CONVERSIONS[style](name);

/** `name` in `style`, any leading `_` kept: `_archiveItemInput` in snake_case is `_archive_item_input`, `_1st` stays `_1st`. */
export function toCaseKeepingUnderscores(name: string, style: CaseStyle): string {
  const leading = /^_*/.exec(name)![0];
  return leading + toCase(name.slice(leading.length), style);
}

/**
 * Ruling D75's rule, kept as the default of the `files` target only: the leading run of capitals lowered, its last
 * capital kept when a lowercase letter follows (`URL` is `url`, `HTTPRequest` is `httpRequest`, `SendURL` is `sendURL`),
 * and nothing else changed (`invoice_paid` stays `invoice_paid`). For a class name it equals `camelCase`; it differs only
 * for a written name that holds `_`, which today names an event's, a command's or an aggregate's file.
 */
export function lowerLeadingCapitals(name: string): string {
  const run = /^\p{Lu}+/u.exec(name)?.[0] ?? "";
  const keep = run.length > 1 && /^\p{Ll}/u.test(name.slice(run.length)) ? run.length - 1 : run.length;
  return name.slice(0, keep).toLowerCase() + name.slice(keep);
}

/**
 * Whether a class name is an identifier as Mesh generates them: an ASCII letter, then ASCII letters, digits and `_` (the
 * `_` only under snake_case or SCREAMING_SNAKE_CASE classes). `_1` converts to `1`, which is none.
 */
export const isClassName = (name: string): boolean => /^[A-Za-z][A-Za-z0-9_]*$/.test(name);

/** Whether `name` is a plain identifier: an ASCII letter, then ASCII letters and digits. */
export const isIdentifier = (name: string): boolean => /^[A-Za-z][A-Za-z0-9]*$/.test(name);
