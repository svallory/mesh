/**
 * The name of the class an event or a command makes, and the name of an entity (`notes/spec/names.md`): each `_` is dropped
 * and the letter after it is upper case, and so is the first letter, so `invoicePaid`, `InvoicePaid` and `invoice_paid` all
 * make `InvoicePaid`. The result is no identifier when the name has no letter to start it (`_1` makes `1`, `__` makes
 * nothing): `isClassName` says so.
 */
export const classNameOf = (name: string): string =>
  name
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

/** Whether `classNameOf` made an identifier. */
export const isClassName = (className: string): boolean => /^[A-Za-z][A-Za-z0-9]*$/.test(className);

/**
 * A class name with its leading run of capitals lowered (ruling D75), the one rule for every file name and identifier Mesh
 * derives from a class name: generated file names, the inverse a missing `belongs-to` is suggested under, and the action an
 * unnamed `on=` names after its command. The run's last capital stays when a lowercase letter follows it, since that capital
 * starts the next word. `Task` is `task`, `URL` is `url`, `HTTPRequest` is `httpRequest`, `URLImport` is `urlImport`,
 * `V2Task` is `v2Task`, `InvoiceLine` is `invoiceLine`. A name with one leading capital loses only its first letter's case,
 * as before D75; a name that starts with no capital is unchanged.
 */
export function camelNameOf(name: string): string {
  const run = /^\p{Lu}+/u.exec(name)?.[0] ?? "";
  const keep = run.length > 1 && /^\p{Ll}/u.test(name.slice(run.length)) ? run.length - 1 : run.length;
  return name.slice(0, keep).toLowerCase() + name.slice(keep);
}
