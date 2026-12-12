import { dirname, resolve } from "node:path";
import type { Diagnostic, Entity, EventDeclaration, Exposure, PublishedEvent, SourcePosition, Surface } from "@meshfw/model";
import { classNameOf } from "./class-name.ts";
import { didYouMean, error } from "./index.ts";

/**
 * One `expose` line as the builder read it, before the entities are known: the absolute path of the file its `entity=`
 * resolved to (absent when it resolved to nothing, which is reported already), and where each listed field is written.
 */
export interface PendingExposure {
  exposure: Exposure;
  target?: string;
  fields: { name: string; position: SourcePosition }[];
  /** Where each action line's name atom is written, for the fix of a misspelt one (the diagnostic sits at the line). */
  actionNames?: ReadonlyMap<Exposure["actions"][number], SourcePosition>;
}
/**
 * One line of a `publishes` section as the builder read it: the absolute path of the file its head resolved to and the
 * name that file gives the event (an alias resolves to the real name, a namespace member to its own).
 */
export interface PendingPublished {
  event: PublishedEvent;
  target: string;
  declared: string;
}
export interface PendingSurface {
  surface: Surface;
  exposures: PendingExposure[];
  publishes: PendingPublished[];
}

const atoms = (names: readonly string[]) => names.map((name) => `:${name}`).join(", ");
const suggestion = (name: string | undefined) => (name === undefined ? "" : ` Did you mean :${name}?`);
const atom = (name: string | undefined) => (name === undefined ? undefined : `:${name}`);

/**
 * What a surface's lines need the built entities for (`notes/architecture/surfaces-design.md`, section 5): the exposed
 * entity's FQN, its actions and its fields. Two expose lines of one name, one entity exposed twice and one action line
 * twice are `mesh_name_duplicate_member` (OD4). An action line names one of the entity's own actions, its `auto=` actions
 * included (`mesh_reference_unknown_action`). `fields=` names an attribute, a `belongs-to` or a computed field (OD3): a `has-many` or
 * a `has-one` is `mesh_option_value` (OD13), since a related record does not leave through a surface, and any other name is
 * `mesh_reference_unknown_member`. An exposure whose `entity=` resolved to no built entity is skipped: its import or reference was
 * reported, and a second diagnostic would only repeat it. A `publishes` line takes the FQN of the event declared in the
 * file its head points to under the name it resolved to; a line whose event was not built (its file did not parse, or
 * its import did not resolve, both reported) is dropped quietly, for the same reason.
 */
export function resolveSurfaces(
  document: { entities: readonly Entity[]; events?: readonly EventDeclaration[] },
  rootPath: string,
  pending: readonly PendingSurface[],
  diagnostics: Diagnostic[],
  nearestName: (name: string, candidates: Iterable<string>) => string | undefined,
): void {
  const byFile = new Map(document.entities.map((entity) => [resolve(rootPath, entity.file), entity] as const));
  const events = document.events ?? [];
  for (const { surface, exposures, publishes } of pending) {
    const unbuilt = new Set<PublishedEvent>();
    for (const { event, target, declared } of publishes) {
      const found = events.find((candidate) => resolve(rootPath, candidate.file) === target && classNameOf(candidate.name) === declared);
      if (found) event.fqn = found.fqn;
      else unbuilt.add(event);
    }
    if (surface.publishes && unbuilt.size) surface.publishes = surface.publishes.filter((event) => !unbuilt.has(event));
    const names = new Set<string>();
    const exposed = new Map<string, Exposure>();
    for (const { exposure, target, fields, actionNames } of exposures) {
      if (names.has(exposure.name))
        diagnostics.push(error("mesh_name_duplicate_member", `Duplicate expose :${exposure.name} in surface ${surface.name}`, exposure.position));
      names.add(exposure.name);
      const entity = target === undefined ? undefined : byFile.get(target);
      if (!entity) continue;
      exposure.entity = entity.fqn;
      const first = exposed.get(entity.fqn);
      if (first)
        diagnostics.push(error("mesh_name_duplicate_member", `${entity.fqn} is already exposed as :${first.name} at line ${first.position.line}: a surface exposes an entity once`, exposure.position));
      else exposed.set(entity.fqn, exposure);
      const actions = [...entity.actions.map((action) => action.name), ...entity.auto];
      const listed = new Set<string>();
      for (const action of exposure.actions) {
        if (!actions.includes(action.name))
          diagnostics.push(error("mesh_reference_unknown_action", `:${action.name} is not an action of ${entity.fqn}: an \`action\` line names one of the entity's own actions${actions.length ? ` (${atoms(actions)})` : ", and it has none"}.${suggestion(nearestName(action.name, actions))}`, action.position, null,
            didYouMean(actionNames?.get(action) ?? action.position, `:${action.name}`, [atom(nearestName(action.name, actions))], action.position)));
        else if (listed.has(action.name))
          diagnostics.push(error("mesh_name_duplicate_member", `Duplicate action :${action.name} in expose :${exposure.name}`, action.position));
        listed.add(action.name);
      }
      const belongsTo = entity.relationships.filter((relationship) => relationship.kind === "belongs-to");
      const leaving = [...entity.attributes.map(({ name }) => name), ...belongsTo.map(({ name }) => name), ...entity.computed.map(({ name }) => name)];
      for (const field of fields) {
        if (leaving.includes(field.name)) continue;
        const related = entity.relationships.find((relationship) => relationship.name === field.name);
        if (related) {
          const target = byFile.get(resolve(rootPath, dirname(entity.file), related.entity.from))?.fqn ?? related.entity.identifier;
          diagnostics.push(error("mesh_option_value", `:${field.name} is a ${related.kind} of ${entity.fqn}, and a related record does not leave through a surface: expose ${target} on a line of its own`, field.position));
          continue;
        }
        // A belongs-to's key column (`ownerId`) is named by its relationship, as the entity file names it.
        const keyed = belongsTo.find((relationship) => relationship.keyColumn === field.name)?.name;
        diagnostics.push(error("mesh_reference_unknown_member", `:${field.name} is not a field of ${entity.fqn}: \`fields=\` names the entity's attributes, belongs-to relationships and computed fields (${atoms(leaving)}).${suggestion(keyed ?? nearestName(field.name, leaving))}`, field.position, null,
          didYouMean(field.position, `:${field.name}`, [atom(keyed ?? nearestName(field.name, leaving))])));
      }
    }
  }
}
