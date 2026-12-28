import { z } from 'zod';

import { checkIdentitySchema, sourcePlaceSchema } from './checks.ts';
import { foreignLineSchema, foreignTextSchema } from './foreign-text.ts';
import { buildClosedSchema, buildKindMarkerSchema, buildKnownListSchema } from './known-values.ts';
import { scoredDimensionSchema } from './package-scores.ts';

// Which functions one version of a package offers to another package, and what their contracts promise. A program offers
// none. It says what the sources state, never that it is proved: only the findings of the registry say that.

// The compiler does not give, so nothing here says:
// - closures, what an impl takes over from its trait unchanged, and a function that a derive makes without a text;
// - a trait that no function here belongs to, and of any trait its place and its doc comment;
// - a type that no signature names, nor a field of such a type; the bounds of the parameters of a type;
// - the lifetimes in a resolved type, and the rest of one longer than 65,536 bytes, which ends in `..`;
// - the name a `pub use` gives: a path keeps the module of its declaration;
// - the definitions below specs/ that a clause names;
// - what a `cfg` leaves out on the one target the compiler read.
// A doc comment is null where the source has none, and also on what a macro wrote, on a declaration that starts within a
// line, and for a comment in another form than `///`.

// As the compiler names a function, such as `acme__shapes::impl-Shape-for-Square::width`; no other function of the
// package has it. A goal of a check names its function by toReportedName of it.
export const compilerPathSchema = foreignLineSchema.brand<'CompilerPath'>();

export type CompilerPath = z.infer<typeof compilerPathSchema>;

const declarationPlaceSchema = sourcePlaceSchema.extend({ path: foreignLineSchema });

const typeUseSchema = z.object({
  // As the source writes it; null where nothing is written, as for `&self`.
  written: foreignTextSchema.nullable(),
  // As the compiler takes it, with every alias and import followed.
  resolved: foreignLineSchema,
});

const genericSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('type'), name: foreignLineSchema }),
  z.object({ kind: z.literal('const'), name: foreignLineSchema, type: foreignLineSchema }),
]);

const ownerSchema = z.discriminatedUnion('kind', [
  // The type the impl is for, and null for the trait of an impl without one.
  z.object({ kind: z.literal('impl'), type: foreignLineSchema, trait: foreignLineSchema.nullable() }),
  z.object({ kind: z.literal('trait'), trait: foreignLineSchema }),
]);

const parameterSchema = z.object({
  // What a clause calls it; null for a pattern.
  name: foreignLineSchema.nullable(),
  // A clause reads a shared one as it is now, and a mutable one before and after the call.
  passing: z.enum(['value', 'shared', 'mutable', 'pinned', 'variadic']),
  type: typeUseSchema,
});

const clauseSchema = z.object({
  // The keyword of Rattle it starts with, such as requires or ensures. A text, since a newer compiler can know more.
  keyword: foreignLineSchema,
  name: foreignLineSchema.nullable(),
  // What stands between its braces, with what a macro filled in.
  text: foreignTextSchema,
  // True for a clause on the raw memory a function takes and gives back, whose text is no fact about its arguments.
  isAboutRawMemory: z.boolean(),
  // null for one inherited from a trait of another crate.
  place: declarationPlaceSchema.nullable(),
});

export type OfferedClause = z.infer<typeof clauseSchema>;

const declarationShape = {
  // To read, with the module it is declared in, such as `<acme__shapes::Square as acme__shapes::Shape>::width`.
  path: foreignLineSchema,
  place: declarationPlaceSchema,
  docComment: foreignTextSchema.nullable(),
  // Of a method, those of its impl or its trait come first; its signature lacks them.
  generics: z.array(genericSchema),
};

// A new kind of an owner, of a generic, or of a passing takes the next formatVersion, since a function reads wrongly
// without it.
const offeredFunctionSchema = z.object({
  ...declarationShape,
  compilerPath: compilerPathSchema,
  name: foreignLineSchema,
  // null for a function of a module.
  owner: ownerSchema.nullable(),
  // Its text up to the first clause or the body.
  signature: foreignTextSchema,
  // What the compiler assumes of its generics, wherever it is written, such as `T: core::cmp::Ord`.
  bounds: z.array(foreignLineSchema),
  parameters: z.array(parameterSchema),
  resultType: typeUseSchema,
  // With those it inherits from a trait.
  clauses: z.array(clauseSchema),
  // False where a clause it inherits could not be read, so clauses is not its whole contract.
  isComplete: z.boolean(),
  // Whether its source marks it as always ending, with the default of its crate applied. A clause can still limit the
  // promise to a condition.
  isTotal: z.boolean(),
  // Whether its source marks it as never panicking, with the same default and the same limit.
  isPanicFree: z.boolean(),
  // Whether it may do any IO, which no clause of it then says.
  isUnconfined: z.boolean(),
  // Whether a proof takes its contract on trust, since its body is of another language.
  isAssumed: z.boolean(),
});

export type OfferedFunction = z.infer<typeof offeredFunctionSchema>;

const fieldSchema = z.object({ name: foreignLineSchema, type: typeUseSchema });

const typeDeclarationShape = {
  ...declarationShape,
  // What holds of each value of the type.
  ghostFields: z.array(z.object({ name: foreignLineSchema, text: foreignTextSchema })),
  // What a clause sees in the place of a value; null where it sees the value itself.
  model: foreignTextSchema.nullable(),
};

const offeredTypeSchema = z.discriminatedUnion('kind', [
  z.object({
    ...typeDeclarationShape,
    kind: z.literal('struct'),
    // The public ones.
    fields: z.array(fieldSchema),
    hasPrivateFields: z.boolean(),
  }),
  z.object({
    ...typeDeclarationShape,
    kind: z.literal('enum'),
    variants: z.array(z.object({ name: foreignLineSchema, fields: z.array(fieldSchema) })),
  }),
]);

export type OfferedType = z.infer<typeof offeredTypeSchema>;

const documentFieldsSchema = checkIdentitySchema.extend({ formatVersion: z.literal(1) });

// As bell or a checker builds it and the registry takes it. Closed, so whoever hands one in cannot state a finding.
export const builtContractsDocumentSchema = buildClosedSchema(
  documentFieldsSchema.extend({ functions: z.array(offeredFunctionSchema), types: z.array(offeredTypeSchema) }),
);

export type BuiltContractsDocument = z.infer<typeof builtContractsDocumentSchema>;

const findingSchema = z.discriminatedUnion('state', [
  z.object({ claim: scoredDimensionSchema, state: z.literal('proved') }),
  z.object({
    claim: scoredDimensionSchema,
    state: z.literal('refuted'),
    // The arguments for which the claim fails; null where Rattle gives none, or the registry had no room for them.
    counterexample: z.object({
      values: z.array(z.object({ name: foreignLineSchema, value: foreignLineSchema })),
    }).nullable(),
  }),
]);

const publishedFunctionSchema = offeredFunctionSchema.extend({
  // What Rattle proved or refuted of the function, at most one per claim, without the ones whose claim or state this
  // reader does not know. A claim without a finding is open: nobody proved it or its opposite.
  findings: buildKnownListSchema({
    entry: findingSchema,
    marker: z.object({
      claim: scoredDimensionSchema,
      state: z.enum(findingSchema.options.map((option) => option.shape.state.value)),
    }),
  }).default([]),
});

export type PublishedFunction = z.infer<typeof publishedFunctionSchema>;

// As the registry serves it, at most CONTRACTS_DOCUMENT_MAX_BYTES. It reads a built document too, whose functions have no
// finding, so a reader takes a local package and a published one alike.
export const contractsDocumentSchema = documentFieldsSchema.extend({
  functions: z.array(publishedFunctionSchema),
  // Without the ones of a kind this reader does not know. The compiler lists a type only where a signature names it, so
  // no reader takes a type that is absent for one the package lacks.
  types: buildKnownListSchema({ entry: offeredTypeSchema, marker: buildKindMarkerSchema(offeredTypeSchema) }),
});

export type ContractsDocument = z.infer<typeof contractsDocumentSchema>;
