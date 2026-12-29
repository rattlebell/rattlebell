import { z } from 'zod';

import { checkIdentitySchema, sourcePlaceSchema } from './checks.ts';
import { foreignLineSchema, foreignTextSchema } from './foreign-text.ts';
import { buildClosedSchema, buildKindMarkerSchema, buildKnownListSchema } from './known-values.ts';
import { scoredDimensionSchema } from './package-scores.ts';

// Which functions one version of a package offers to another package, and what their contracts promise. A program offers
// none. It says what the sources state, never that it is proved: only the findings of the registry say that.

// As the compiler names a function, such as `acme__shapes::impl-Shape-for-Square::width`; no other function of the
// package has it. A goal of a check names its function by toReportedName of it.
export const compilerPathSchema = foreignLineSchema.brand<'CompilerPath'>();

export const declarationPlaceSchema = sourcePlaceSchema.extend({ path: foreignLineSchema });

export const typeUseSchema = z.object({
  // As the source writes it; null where nothing is written, as for `&self`.
  written: foreignTextSchema.nullable(),
  // As the compiler takes it, with every alias and import followed, and without lifetimes. A text longer than 65,536
  // bytes ends in `..`.
  resolved: foreignLineSchema,
});

export type TypeUse = z.infer<typeof typeUseSchema>;

export const genericSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('type'), name: foreignLineSchema }),
  z.object({ kind: z.literal('const'), name: foreignLineSchema, type: foreignLineSchema }),
]);

export type OfferedGeneric = z.infer<typeof genericSchema>;

export const ownerSchema = z.discriminatedUnion('kind', [
  // The type the impl is for, and null for the trait of an impl without one.
  z.object({ kind: z.literal('impl'), type: foreignLineSchema, trait: foreignLineSchema.nullable() }),
  // A trait stands only as the owner of its functions, without its place and its doc comment.
  z.object({ kind: z.literal('trait'), trait: foreignLineSchema }),
]);

// How a parameter is passed. A clause reads a shared one as it is now, and a mutable one before and after the call.
export const passingSchema = z.enum(['value', 'shared', 'mutable', 'pinned', 'variadic']);

const parameterSchema = z.object({
  // What a clause calls it; null for a pattern.
  name: foreignLineSchema.nullable(),
  passing: passingSchema,
  // null for a variadic one, which takes any further arguments.
  type: typeUseSchema.nullable(),
});

const clauseSchema = z.object({
  // The keyword of Rattle it starts with, such as requires or ensures. A text, since a newer compiler can know more.
  keyword: foreignLineSchema,
  name: foreignLineSchema.nullable(),
  // What stands between its braces, with what a macro filled in. It can name definitions below specs/, which the document
  // does not hold.
  text: foreignTextSchema,
  // True for a clause on the raw memory a function takes and gives back, whose text is no fact about its arguments.
  isAboutRawMemory: z.boolean(),
  // null for one inherited from a trait of another crate.
  place: declarationPlaceSchema.nullable(),
});

export type OfferedClause = z.infer<typeof clauseSchema>;

// Whether the clause is about the calls of the system, which Rattle says by its name.
export const isIoClause = (clause: { name: string | null; }): boolean =>
{
  return clause.name === 'io';
};

const declarationShape = {
  // To read, such as `<acme__shapes::Square as acme__shapes::Shape>::width`. A method stands under its type and its trait,
  // not under the module of its impl. Every other path names the module of the declaration, since the compiler does not
  // name what a `pub use` gives.
  path: foreignLineSchema,
  place: declarationPlaceSchema,
  // null where the source has none, for what a macro wrote, for a declaration that starts within a line, and for a
  // comment in another form than `///`.
  docComment: foreignTextSchema.nullable(),
  // Of a method, those of its impl or its trait come first; its signature lacks them. Of a type, the bounds of its
  // parameters are missing.
  generics: z.array(genericSchema),
};

// No closure, nothing an impl takes over from its trait unchanged, and no function a derive makes without a text. A new
// kind of an owner, of a generic, or of a passing takes the next formatVersion, since a function reads wrongly without
// it.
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
  // Whether its source marks it as always ending, with the default of its crate applied unless it is of another language.
  // What a derive writes takes that default, not the mark of its type. A clause can still limit the promise to a
  // condition.
  isTotal: z.boolean(),
  // Whether its source marks it as never panicking, with the same default and the same limit.
  isPanicFree: z.boolean(),
  // Whether it may do any IO, which no clause of it then says.
  isUnconfined: z.boolean(),
  // Whether a proof takes its contract on trust, since its body is of another language.
  isAssumed: z.boolean(),
});

export type OfferedFunction = z.infer<typeof offeredFunctionSchema>;

// A field and a variant stand without their doc comments, which the compiler does not name.
export const fieldSchema = z.object({ name: foreignLineSchema, type: typeUseSchema });

export type OfferedField = z.infer<typeof fieldSchema>;

export const variantSchema = z.object({ name: foreignLineSchema, fields: z.array(fieldSchema) });

export type OfferedVariant = z.infer<typeof variantSchema>;

const typeDeclarationShape = {
  ...declarationShape,
  // What holds of each value of the type.
  ghostFields: z.array(z.object({ name: foreignLineSchema, text: foreignTextSchema })),
  // What a clause sees in the place of a value; null where it sees the value itself.
  model: foreignTextSchema.nullable(),
};

// The compiler names a type only where a signature names it or a field of another type it names, so a type the package
// offers can be absent.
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
    variants: z.array(variantSchema),
  }),
]);

export type OfferedType = z.infer<typeof offeredTypeSchema>;

// The compiler names functions, structs, and enums alone, so no constant, static, type alias, trait, or macro stands in a
// document. It reads the sources for one target, so nothing that a `cfg` leaves out there does either.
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

export type PublishedFinding = z.infer<typeof findingSchema>;

const publishedFunctionSchema = offeredFunctionSchema.extend({
  // What Rattle proved or refuted of the function, without the ones whose claim or state this reader does not know. The
  // registry states at most one per claim, which no schema enforces. A claim without a finding is open: nobody proved it
  // or its opposite.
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
  // Without the ones of a kind this reader does not know.
  types: buildKnownListSchema({ entry: offeredTypeSchema, marker: buildKindMarkerSchema(offeredTypeSchema) }),
});

export type ContractsDocument = z.infer<typeof contractsDocumentSchema>;

// What the registry answers for one version. Closed: a released client refuses the whole answer for a state it does not
// know, so a new reason for a missing document adds a field, never a state.
export const contractsDocumentReadingSchema = z.discriminatedUnion('state', [
  // The fields of the document stand beside the state, so contractsDocumentSchema reads this answer too.
  contractsDocumentSchema.extend({ state: z.literal('available') }),
  // The registry has no document yet, and one is on its way.
  z.object({ state: z.literal('pending') }),
  // No document is on its way, such as for a version the platform refused. Only a later check of the version can bring
  // one.
  z.object({ state: z.literal('none') }),
]);

export type ContractsDocumentReading = z.infer<typeof contractsDocumentReadingSchema>;
