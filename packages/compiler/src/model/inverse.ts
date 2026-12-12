import { dirname, resolve } from "node:path";
import type { Entity, ModelDocument, Relationship } from "@meshfw/model";
import { entitiesByFile, keyHolderOf } from "./key-holder.ts";

/**
 * Why a relationship a rollup or computed field reads cannot be loaded, when `inverse` was not found: the key holder (the
 * target, or the link entity of a `through=`) has several `belongs-to` back and none was chosen (the relationship's own `mesh_relationship_inverse_required` already says so
 * where it is declared; this says it where it is used, listing the candidates). Null when the declaration already
 * carries the one error: a target with no `belongs-to` back is `mesh_relationship_no_inverse` at the `has-many` or `has-one` line,
 * and a bad `inverse=` is `mesh_relationship_inverse_unknown` or `mesh_relationship_inverse_entity` there.
 */
export function inverseProblem(
  document: ModelDocument,
  owner: Entity,
  relation: Relationship,
): { code: "mesh_relationship_inverse_required"; because: string; fix: string } | null {
  const byFile = entitiesByFile(document);
  const targetOf = (from: Entity, other: Relationship) => byFile.get(resolve(dirname(from.file), other.entity.from));
  const target = keyHolderOf(byFile, owner, relation);
  const names = (target?.relationships ?? [])
    .filter((other) => other.kind === "belongs-to" && targetOf(target!, other) === owner)
    .map((other) => other.name);
  if (names.length <= 1) return null;
  const list = names.map((name) => `:${name}`).join(", ");
  return {
    code: "mesh_relationship_inverse_required",
    because: `${target!.fqn} has ${names.length} belongs-to back to ${owner.fqn} (${list}) and ${relation.kind} :${relation.name} does not say which it follows`,
    fix: `Choose one: \`inverse=:${names[0]}\``,
  };
}
