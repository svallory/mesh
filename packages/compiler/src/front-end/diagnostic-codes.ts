/**
 * MX's diagnostic codes as Mesh's: `MESH_DIALECT.diagnosticCodes`. MX applies the map
 * to every diagnostic `lowerSource` and `checkDialectFile` report on an entity file (since MX 0.1.0-alpha.27), so the
 * build and the editor show the same `mesh_*` code for one mistake. Only the code changes: message, position and
 * severity stay MX's. A code a Mesh hook gives (`ctx.report(message, { code: "mesh_x_y" })`) is never renamed.
 *
 * Every code in MX's catalogue (`MX_DIAGNOSTIC_CODES`) has an entry except the four in `MX_KEPT_CODES`, and the type
 * below fails the type check when MX adds a code the map leaves out (`test/diagnostic-codes.test.ts` fails too).
 *
 * The rule (rulings D76 and D80): a code is lowercase, `mesh_`, its category, then the MX code's own words, so MX's
 * catalogue still explains it. The category says what the code is about in Mesh: `parse` (the text does not parse),
 * `tag` (a tag against its contract), `template` (MX's template constructs, which a Mesh file refuses), `project` (the
 * dialect, its manifest and tag files) or `option`. MX's "attribute" (`ATTRIBUTE`, `ATTR`) is read
 * as Mesh's "option": in Mesh a `key=value` on a line is an option, and an attribute is an entity's data member
 * (`string :title`). So `MX_UNKNOWN_ATTRIBUTE` is `mesh_option_unknown`, and an MX attribute tag is an option tag
 * (`MX_UNKNOWN_ATTRIBUTE_TAG` is `mesh_option_tag_unknown`). The exceptions carry a note: an MX code whose mistake Mesh
 * already reports under its own code reuses that code (one code per meaning), and an MX word that means something else
 * in Mesh takes Mesh's word.
 */
import type { MxDiagnosticCode } from "@mxlang/core";

/**
 * The codes that stay MX's on a Mesh file. `MX_INTERNAL_ERROR` (a bug in MX) and `MX_DIALECT_HOOK_ERROR` (a Mesh hook
 * that broke MX's contract) cannot be renamed; `MX_DIALECT_ERROR` and `MX_DIALECT_WARNING` (a Mesh hook's error or
 * warning that gave no code) are ignored in a map. Each points at a bug in MX or in Mesh's dialect, not at the file.
 */
export const MX_KEPT_CODES = Object.freeze(["MX_INTERNAL_ERROR", "MX_DIALECT_HOOK_ERROR", "MX_DIALECT_ERROR", "MX_DIALECT_WARNING"] as const);

/** Each MX code Mesh renames, to its `mesh_*` code. */
export const MX_TO_MESH_CODES = Object.freeze({
  MX_INVALID_ATTRIBUTE: "mesh_option_invalid",
  // Mesh refuses every `:=` as `mesh_syntax_invalid` (`contracts.ts`, `syntax/atoms-sugars.ts`).
  MX_INVALID_BOUND_ATTRIBUTE: "mesh_syntax_invalid",
  MX_DUPLICATE_VALUE_ATTRIBUTE: "mesh_option_duplicate_value",
  MX_UNSUPPORTED_TAG_ARGUMENTS: "mesh_tag_unsupported_arguments",
  MX_INVALID_EXPRESSION: "mesh_template_invalid_expression",
  MX_INVALID_IF: "mesh_template_invalid_if",
  MX_INVALID_FOR: "mesh_template_invalid_for",
  MX_INVALID_CONST: "mesh_template_invalid_const",
  MX_INVALID_DEFINE: "mesh_template_invalid_define",
  MX_INVALID_RETURN: "mesh_template_invalid_return",
  MX_INVALID_TRY: "mesh_template_invalid_try",
  MX_INVALID_STATEMENT: "mesh_template_invalid_statement",
  MX_INVALID_TAG_NAME: "mesh_tag_invalid_name",
  MX_UNBOUND_COMPONENT: "mesh_tag_unbound_component",
  MX_INVALID_TAG_CALL: "mesh_tag_invalid_call",
  // Mesh refuses a tag variable as `mesh_syntax_invalid` (`contracts.ts`: "variable bindings are not entity declarations").
  MX_INVALID_TAG_VAR: "mesh_syntax_invalid",
  MX_INVALID_ATTRIBUTE_TAG: "mesh_option_tag_invalid",
  MX_UNKNOWN_ATTRIBUTE_TAG: "mesh_option_tag_unknown",
  MX_MISSING_ATTRIBUTE_TAG: "mesh_option_tag_missing",
  MX_REPEATED_ATTRIBUTE_TAG: "mesh_option_tag_repeated",
  MX_INVALID_CALLEE_INPUT: "mesh_tag_invalid_callee_input",
  MX_UNSUPPORTED_CONSTRUCT: "mesh_tag_unsupported_construct",
  MX_INERT_TAG_SHAPE: "mesh_tag_inert_shape",
  MX_RESERVED_EFFECT_TAG: "mesh_tag_reserved_effect",
  MX_LET_WRITE_IN_RENDER: "mesh_template_let_write_in_render",
  MX_LET_WRITE_BEFORE_DECLARATION: "mesh_template_let_write_before_declaration",
  MX_CONST_WRITE_BEFORE_DECLARATION: "mesh_template_const_write_before_declaration",
  MX_LET_LOOP_ASSIGNMENT: "mesh_template_let_loop_assignment",
  MX_TAG_VAR_SELF_READ: "mesh_template_tag_var_self_read",
  MX_DEFINE_READ_BEFORE_DECLARATION: "mesh_template_define_read_before_declaration",
  MX_READONLY_BINDING_WRITE: "mesh_template_readonly_binding_write",
  MX_STALE_DERIVED_READ: "mesh_template_stale_derived_read",
  MX_RENDER_ONLY_IN_MODULE: "mesh_template_render_only_in_module",
  // In an entity file every module binding is an import (`static`, `server`, `client` and `export` are refused first), and Mesh
  // reports a name two imports bind as `mesh_reference_duplicate_import` at the same name. MX checks the module scope only under tag rules
  // other than `none`, so for an import only Mesh's check fires on a Mesh file. One case of MX's code does reach a Mesh file,
  // where nothing is imported: inside a function's body, a namespace that holds a value followed by an enum of its name
  // (`() => { namespace A { ... } enum A { ... } }`), at the enum's name (since MX 0.1.0-alpha.37).
  MX_DUPLICATE_DECLARATION: "mesh_reference_duplicate_import",
  MX_UNDECLARED_EXPORT: "mesh_template_undeclared_export",
  MX_UNSUPPORTED_MARKO_FILE: "mesh_template_unsupported_marko_file",
  MX_INVALID_SHORTHAND: "mesh_parse_invalid_shorthand",
  // A `.class` shorthand beside a `class=` (since MX 0.1.0-alpha.38; was `MX_DIALECT_HOOK_ERROR`). A Mesh line head has no
  // `.class` shorthand (`tagShorthands: false`), so it does not reach a Mesh file; the entry keeps the map whole.
  MX_MERGED_SHORTHAND_CLASS: "mesh_parse_merged_shorthand_class",
  MX_RESERVED_BINDING: "mesh_template_reserved_binding",
  MX_RESERVED_INPUT: "mesh_tag_reserved_input",
  MX_INVALID_ACCESSOR_ASSIGNMENT: "mesh_template_invalid_accessor_assignment",
  // Mesh's own rows refuse `&x` or `%.x` where they cannot go as `mesh_syntax_invalid` (`syntax/member.ts`, `syntax/transaction.ts`).
  MX_INVALID_TRIGGER_USE: "mesh_syntax_invalid",
  MX_NO_LOWERING: "mesh_tag_no_lowering",
  MX_UNKNOWN_TAG: "mesh_tag_unknown",
  MX_RESERVED_TAG: "mesh_tag_reserved",
  MX_INVALID_DEFAULT_TAG: "mesh_tag_invalid_default",
  MX_UNKNOWN_ATTRIBUTE: "mesh_option_unknown",
  MX_MISSING_ATTRIBUTE: "mesh_option_missing",
  // The code Mesh's own value checks give (`contracts.ts`).
  MX_INVALID_ATTRIBUTE_VALUE: "mesh_option_value",
  MX_CONTENT_NOT_ALLOWED: "mesh_tag_content_not_allowed",
  MX_PARENT_NOT_ALLOWED: "mesh_tag_parent_not_allowed",
  MX_TAG_NOT_ALLOWED: "mesh_tag_not_allowed",
  MX_TEXT_NOT_ALLOWED: "mesh_tag_text_not_allowed",
  MX_REPEATED_CHILD: "mesh_tag_repeated_child",
  MX_MISSING_CHILD: "mesh_tag_missing_child",
  MX_UNCHECKABLE_CHILD: "mesh_tag_uncheckable_child",
  MX_NEAR_EXPLICIT_CHILD: "mesh_tag_near_explicit_child",
  MX_STRUCTURAL_CONSTRUCT: "mesh_tag_structural_construct",
  // Mesh's word for the file is "entity file".
  MX_NOT_IN_DATA_FILE: "mesh_tag_not_in_entity_file",
  MX_INVALID_CONTRACT: "mesh_project_invalid_contract",
  MX_INVALID_DIALECT_CONTRACT: "mesh_project_invalid_dialect_contract",
  MX_INVALID_PARSE_OPTIONS: "mesh_project_invalid_parse_options",
  // `CONFIG` is `mesh.config.ts` in Mesh's codes (`mesh_config_invalid`); this is `package.json#mx`.
  MX_INVALID_CONFIG: "mesh_project_invalid_mx_config",
  MX_MODULE_LOAD_FAILED: "mesh_project_module_load_failed",
  MX_INVALID_DIALECT_MANIFEST: "mesh_project_invalid_dialect_manifest",
  MX_DIALECT_CONFLICT: "mesh_project_dialect_conflict",
  MX_INVALID_DIALECT_MODULE: "mesh_project_invalid_dialect_module",
  MX_INVALID_API_USE: "mesh_project_invalid_api_use",
  MX_TAG_FILE_ERROR: "mesh_project_tag_file_error",
  MX_TAG_FILE_CYCLE: "mesh_project_tag_file_cycle",
  MX_INVALID_TAG_FILE_NAME: "mesh_project_invalid_tag_file_name",
  MX_TAG_HOOK_ERROR: "mesh_project_tag_hook_error",
  MX_TAG_ERROR: "mesh_project_tag_error",
  MX_EXPECTED_SINGLE_EXPRESSION: "mesh_parse_expected_single_expression",
  MX_PARSE_EXPRESSION: "mesh_parse_expression",
  MX_TAG_NAME_MISSING: "mesh_parse_tag_name_missing",
  MX_STATEMENT_IN_HTML_MODE: "mesh_parse_statement_in_html_mode",
  MX_RESERVED_TAG_NAME: "mesh_tag_reserved_name",
  MX_ATTRIBUTE_TAG_AT_ROOT: "mesh_option_tag_at_root",
  MX_UNESCAPED_PLACEHOLDER_IN_ATTRIBUTE_VALUE: "mesh_option_unescaped_placeholder",
  MX_TAG_TYPES_MISMATCH: "mesh_parse_tag_types_mismatch",
  // Its own code, not `mesh_parse_invalid_shorthand` or `mesh_parse_invalid_tag_shorthand`: those are a malformed `#id`/`.class`
  // in a language that has the shorthands, and Mesh's has none (`tagShorthands: false`, `syntax/mesh.ts`).
  MX_NO_TAG_SHORTHAND: "mesh_parse_no_tag_shorthand",
  MX_INPUT_ENDS_IN_DELIMITER: "mesh_parse_input_ends_in_delimiter",
  // Mesh's front end is its compiler's first half (`src/front-end/`); this is MX's parser.
  MX_FRONT_END_INTERNAL: "mesh_parse_internal",
  MX_PARSE_EXTRA_CLOSING_TAG: "mesh_parse_extra_closing_tag",
  MX_PARSE_INVALID_ATTRIBUTE_ARGUMENT: "mesh_parse_invalid_option_argument",
  MX_PARSE_INVALID_ATTRIBUTE_NAME: "mesh_parse_invalid_option_name",
  MX_PARSE_INVALID_ATTRIBUTE_VALUE: "mesh_parse_invalid_option_value",
  MX_PARSE_INVALID_CHARACTER: "mesh_parse_invalid_character",
  MX_PARSE_INVALID_CODE_AFTER_SEMICOLON: "mesh_parse_invalid_code_after_semicolon",
  MX_PARSE_INVALID_EXPRESSION: "mesh_parse_invalid_expression",
  MX_PARSE_INVALID_INDENTATION: "mesh_parse_invalid_indentation",
  MX_PARSE_INVALID_LINE_START: "mesh_parse_invalid_line_start",
  MX_PARSE_INVALID_REGULAR_EXPRESSION: "mesh_parse_invalid_regular_expression",
  MX_PARSE_INVALID_STRING: "mesh_parse_invalid_string",
  MX_PARSE_INVALID_TAG_ARGUMENT: "mesh_parse_invalid_tag_argument",
  MX_PARSE_INVALID_TAG_SHORTHAND: "mesh_parse_invalid_tag_shorthand",
  MX_PARSE_INVALID_TEMPLATE_STRING: "mesh_parse_invalid_template_string",
  MX_PARSE_MALFORMED_CDATA: "mesh_parse_malformed_cdata",
  MX_PARSE_MALFORMED_CLOSE_TAG: "mesh_parse_malformed_close_tag",
  MX_PARSE_MALFORMED_COMMENT: "mesh_parse_malformed_comment",
  MX_PARSE_MALFORMED_DECLARATION: "mesh_parse_malformed_declaration",
  MX_PARSE_MALFORMED_DOCUMENT_TYPE: "mesh_parse_malformed_document_type",
  MX_PARSE_MALFORMED_OPEN_TAG: "mesh_parse_malformed_open_tag",
  MX_PARSE_MALFORMED_PLACEHOLDER: "mesh_parse_malformed_placeholder",
  MX_PARSE_MISMATCHED_CLOSING_TAG: "mesh_parse_mismatched_closing_tag",
  MX_PARSE_MISSING_END_TAG: "mesh_parse_missing_end_tag",
  MX_PARSE_MISSING_TAG_VARIABLE: "mesh_parse_missing_tag_variable",
  MX_PARSE_RESERVED_TAG_NAME: "mesh_parse_reserved_tag_name",
  MX_PARSE_ROOT_TAG_ONLY: "mesh_parse_root_tag_only",
  MX_PARSE_INVALID_TAG_PARAMS: "mesh_parse_invalid_tag_params",
  MX_PARSE_INVALID_TAG_TYPES: "mesh_parse_invalid_tag_types",
  MX_PARSE_INVALID_ATTR_TYPE_PARAMS: "mesh_parse_invalid_option_type_params",
  MX_PARSE_AMBIGUOUS_ATTRIBUTE_VALUE: "mesh_parse_ambiguous_option_value",
  MX_PARSE_INVALID_HTML_COMMENT: "mesh_parse_invalid_html_comment",
  MX_PARSE_MALFORMED_BLOCK_TAG: "mesh_parse_malformed_block_tag",
  MX_PARSE_MALFORMED_FILTER: "mesh_parse_malformed_filter",
  // As `MX_INVALID_CONFIG`.
  MX_IGNORED_CONFIG: "mesh_project_ignored_mx_config",
  MX_SHADOWED_CONTRACT: "mesh_project_shadowed_contract",
  MX_MISPLACED_TAG_FILE: "mesh_project_misplaced_tag_file",
  MX_SIDECAR_IGNORED: "mesh_project_sidecar_ignored",
  MX_DOTTED_TAG_FILE_NAME: "mesh_project_dotted_tag_file_name",
  MX_DUPLICATE_ATTRIBUTE: "mesh_option_duplicate",
  MX_NOT_A_DOM_EVENT: "mesh_tag_not_a_dom_event",
  MX_DEFINE_CONTENT_DROPPED: "mesh_template_define_content_dropped",
  MX_DEFINE_EXTRA_PARAMS: "mesh_template_define_extra_params",
  MX_LOWERCASE_BINDING_NOT_CALLED: "mesh_template_lowercase_binding_not_called",
  MX_UNREADABLE_CALLEE_INPUT: "mesh_tag_unreadable_callee_input",
  MX_BODY_DROPPED: "mesh_tag_body_dropped",
  MX_ATTRIBUTE_TAG_DROPPED: "mesh_option_tag_dropped",
  // The arguments of an option on a `define` or `const` (since MX 0.1.0-alpha.38). A Mesh file refuses both tags first.
  MX_ATTRIBUTE_ARGUMENTS_DROPPED: "mesh_option_arguments_dropped",
} satisfies Record<Exclude<MxDiagnosticCode, (typeof MX_KEPT_CODES)[number]>, `mesh_${string}`>);
