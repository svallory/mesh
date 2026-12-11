import type { Generator } from "../emit.ts";
import { globalsView, type GlobalsImport, type GlobalsView } from "../views/globals.ts";
import { expressionsGenerator } from "./expressions.ts";
import { handlersGenerator } from "./handlers.ts";
import { outputPrefix } from "./order.ts";
import { servicesGenerator } from "./services.ts";

/**
 * The generators whose printed plain functions may bind a library type or value outside `GLOBAL_ALIASES` (an authored
 * body that names `Record` or `ReadonlyArray`, ruling D70; or reads `WeakMap` or `TextEncoder`, bead mesh-6d59), which
 * `$globals.ts` must then export.
 */
const AUTHORED: readonly Generator<{ readonly globals: GlobalsImport | null }>[] = [expressionsGenerator, handlersGenerator, servicesGenerator];

/** `<output>/$globals.ts`: the globals the generated files use, under `$` names no entity file can take. */
export const globalsGenerator: Generator<GlobalsView> = {
  name: "globals",
  template: "globals.ts.jig",
  views(input) {
    // The views are pure functions of the input, so building them again gives what the files were printed from.
    const imports = AUTHORED.flatMap((generator) => generator.views(input).map(({ view }) => view.globals));
    const library = imports.flatMap((globals) => globals?.libraryTypes ?? []);
    const values = imports.flatMap((globals) => globals?.libraryValues ?? []);
    return [{ path: `${outputPrefix(input.config)}/$globals.ts`, view: globalsView(library, values) }];
  },
};
