import type { SourcePlace } from '@rattlebell/contract/checks';
import type { OfferedClause, OfferedFunction, OfferedType } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';
import type { ForeignLine, ForeignText } from '@rattlebell/contract/foreign-text';

import type { ContractsOutcomeLoaded, ProjectRunTimedOut, SourcesRejected } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { DeclarationPlace } from './doc-comments.ts';
import type { ToolProject } from './tool-project.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { compilerPathSchema } from '@rattlebell/contract/contracts-document';
import { foreignLineSchema, foreignTextSchema } from '@rattlebell/contract/foreign-text';
import { buildKnownKindSchema } from '@rattlebell/contract/known-values';
import { z } from 'zod';

import { readSourcesRejected } from './build-answer.ts';
import {
  buildReportReader,
  buildUnknownFormCause,
  readReportEnd,
  takeSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
} from './diagnostic-lines.ts';
import { findDocComment, splitSourceLines } from './doc-comments.ts';
import { findSourcePlace } from './tool-project.ts';

// Each text of the document is parsed here by the schema that cleans it. The others are read as the tool wrote them, and
// one of them reaches the document only through the same schemas.

const placeSchema = z.object({ file: z.string(), ...toolPlaceShape });

type LinePlace = z.output<typeof placeSchema>;

const typeUseSchema = z.object({ written: foreignTextSchema.nullable(), resolved: foreignLineSchema });

// What each `$name` of a text that a macro wrote stands for, by that name.
const macroValuesSchema = z.record(z.string(), z.string());

const genericSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('type'), name: foreignLineSchema }),
  z.object({ kind: z.literal('const'), name: foreignLineSchema, type: foreignLineSchema }),
]);

const ownerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('impl'), type: foreignLineSchema, trait: foreignLineSchema.nullable() }),
  z.object({ kind: z.literal('trait'), trait: foreignLineSchema }),
]);

const clauseSchema = z.object({
  kind: foreignLineSchema,
  name: foreignLineSchema.nullable(),
  text: z.string(),
  values: macroValuesSchema,
  starred: z.boolean(),
  at: placeSchema.nullable(),
});

type ClauseLine = z.output<typeof clauseSchema>;

const crateLineSchema = z.object({
  reason: z.literal('crate'),
  crate: z.string(),
  marks: z.array(z.string()),
  // Whether its functions may do any IO unless they say otherwise.
  unconfined: z.boolean(),
});

type CrateLine = z.output<typeof crateLineSchema>;

// What decides whether the root offers a declaration; null in another crate than its own.
const exportedSchema = z.boolean().nullable();

// The rest of either line is read only where the root offers what it names.
const functionLineSchema = z.looseObject({ reason: z.literal('function'), exported: exportedSchema });
const typeLineSchema = z.looseObject({ reason: z.literal('type'), exported: exportedSchema });

type DeclarationLine = z.output<typeof functionLineSchema> | z.output<typeof typeLineSchema>;

const offeredFunctionLineSchema = z.object({
  name: foreignLineSchema,
  path: compilerPathSchema,
  at: placeSchema,
  header: foreignTextSchema,
  from_macro: z.boolean(),
  owner: ownerSchema.nullable(),
  // A text, since a newer tool can know more of them.
  implementation: z.string(),
  marks: z.array(z.string()),
  generics: z.array(genericSchema),
  bounds: z.array(foreignLineSchema),
  parameters: z.array(z.object({
    name: foreignLineSchema.nullable(),
    mode: z.enum(['value', 'shared', 'mutable', 'pinned', 'variadic']),
    type: typeUseSchema,
  })),
  result: typeUseSchema,
  clauses: z.array(clauseSchema),
  clauses_complete: z.boolean(),
});

type OfferedFunctionLine = z.output<typeof offeredFunctionLineSchema>;

const offeredTypeLineShape = {
  path: foreignLineSchema,
  at: placeSchema,
  generics: z.array(genericSchema),
  ghost_fields: z.array(z.object({ name: foreignLineSchema, text: z.string(), values: macroValuesSchema })),
  model: foreignTextSchema.nullable(),
};

const fieldSchema = z.object({ name: foreignLineSchema, type: typeUseSchema });

const offeredTypeLineSchema = z.discriminatedUnion('kind', [
  z.object({
    ...offeredTypeLineShape,
    kind: z.literal('struct'),
    fields: z.array(fieldSchema.extend({ visibility: z.string() })),
  }),
  z.object({
    ...offeredTypeLineShape,
    kind: z.literal('enum'),
    variants: z.array(z.object({ name: foreignLineSchema, fields: z.array(fieldSchema) })),
  }),
]);

type OfferedTypeLine = z.output<typeof offeredTypeLineSchema>;

const knownTypeLineSchema = buildKnownKindSchema(offeredTypeLineSchema);

const contractsFinishedLineSchema = z.object({
  reason: z.literal('contracts-finished'),
  exit_status: z.number().int(),
  // How many lines name a function, and how many a type.
  functions: z.number().int().nonnegative(),
  types: z.number().int().nonnegative(),
  message: z.string().nullable(),
});

type ContractsEnd = z.output<typeof contractsFinishedLineSchema>;

const contractsLineSchema = z.discriminatedUnion('reason', [
  crateLineSchema,
  functionLineSchema,
  typeLineSchema,
  toolErrorLineSchema,
  contractsFinishedLineSchema,
]);

// Keeps the variants of a union apart.
type WithoutDocComment<TDeclaration> = TDeclaration extends unknown ? Omit<TDeclaration, 'docComment'> : never;

type ListedDeclaration<TDeclaration> = {
  declaration: WithoutDocComment<TDeclaration>;
  // Where the search for its doc comment starts; null where a macro wrote it, whose call another comment can precede.
  docPlace: ToolFilePlace | null;
};

type ToolFilePlace = DeclarationPlace & {
  // As the tool names the file.
  toolFilePath: string;
};

type DeclarationLists = {
  functions: ListedDeclaration<OfferedFunction>[];
  types: ListedDeclaration<OfferedType>[];
};

// What the root offers, before the sources were read for the doc comments.
export type ContractsOutcomeListed = DeclarationLists & { kind: 'listed'; };

type ContractsFindings = DeclarationLists & {
  // The crate the next declarations belong to; null before the first one.
  crateLine: CrateLine | null;
  // Of every crate, also those the root does not offer.
  functionLineCount: number;
  typeLineCount: number;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const findRootPlace = (toolProject: ToolProject, toolPlace: LinePlace): SourcePlace | null =>
{
  return findSourcePlace({ toolProject: toolProject, crateName: toolProject.rootCrate.name, toolPlace: toolPlace });
};

const toForeignPlace = (place: SourcePlace): OfferedFunction['place'] =>
{
  return { path: foreignLineSchema.parse(place.path), line: place.line, column: place.column };
};

const toToolFilePlace = (toolPlace: LinePlace, place: SourcePlace): ToolFilePlace =>
{
  return { toolFilePath: toolPlace.file, line: place.line, column: place.column };
};

const fillMacroValues = (text: string, macroValues: Record<string, string>): ForeignText =>
{
  return foreignTextSchema.parse(text.replaceAll(/\$\w+/gu, (name) => macroValues[name] ?? name));
};

const toOfferedClause = (toolProject: ToolProject, clause: ClauseLine): OfferedClause =>
{
  const place = clause.at === null ? null : findRootPlace(toolProject, clause.at);

  return {
    keyword: clause.kind,
    name: clause.name,
    text: fillMacroValues(clause.text, clause.values),
    isAboutRawMemory: clause.starred,
    // Also null for one inherited from another crate of the project, since a place names no crate.
    place: place === null ? null : toForeignPlace(place),
  };
};

// The path of the compiler names an impl by a number of parts no person reads, so its owner gives the path instead.
const buildReadablePath = (line: OfferedFunctionLine): ForeignLine =>
{
  const owner = line.owner;

  if (owner === null)
  {
    return line.path;
  }

  switch (owner.kind)
  {
    case 'impl':
      return foreignLineSchema.parse(
        owner.trait === null ? `${owner.type}::${line.name}` : `<${owner.type} as ${owner.trait}>::${line.name}`,
      );
    case 'trait':
      return foreignLineSchema.parse(`${owner.trait}::${line.name}`);
  }
};

const isUnconfinedFunction = (crateLine: CrateLine, line: OfferedFunctionLine): boolean =>
{
  return line.marks.includes('unconfined')
    || (crateLine.unconfined && !line.clauses.some((clause) => clause.name === 'io'));
};

const toListedFunction = (params: {
  toolProject: ToolProject;
  crateLine: CrateLine;
  place: SourcePlace;
  line: OfferedFunctionLine;
}): ListedDeclaration<OfferedFunction> =>
{
  const isTotal = params.line.marks.includes('total')
    || (params.crateLine.marks.includes('total') && !params.line.marks.includes('partial'));

  return {
    declaration: {
      path: buildReadablePath(params.line),
      compilerPath: params.line.path,
      name: params.line.name,
      owner: params.line.owner,
      place: toForeignPlace(params.place),
      signature: params.line.header,
      generics: params.line.generics,
      bounds: params.line.bounds,
      parameters: params.line.parameters.map((parameter) =>
      {
        return { name: parameter.name, passing: parameter.mode, type: parameter.type };
      }),
      resultType: params.line.result,
      clauses: params.line.clauses.map((clause) => toOfferedClause(params.toolProject, clause)),
      isComplete: params.line.clauses_complete,
      isTotal: isTotal,
      // The mark total says it too.
      isPanicFree: isTotal || [...params.line.marks, ...params.crateLine.marks].includes('never_panics'),
      isUnconfined: isUnconfinedFunction(params.crateLine, params.line),
      isAssumed: params.line.implementation === 'foreign',
    },
    docPlace: params.line.from_macro ? null : toToolFilePlace(params.line.at, params.place),
  };
};

const toOfferedType = (place: SourcePlace, line: OfferedTypeLine): WithoutDocComment<OfferedType> =>
{
  const declaration = {
    path: line.path,
    place: toForeignPlace(place),
    generics: line.generics,
    ghostFields: line.ghost_fields.map((ghostField) =>
    {
      return { name: ghostField.name, text: fillMacroValues(ghostField.text, ghostField.values) };
    }),
    model: line.model,
  };

  switch (line.kind)
  {
    case 'struct':
    {
      const publicFields = line.fields.filter((field) => field.visibility === 'pub');

      return {
        ...declaration,
        kind: 'struct',
        fields: publicFields.map((field) => ({ name: field.name, type: field.type })),
        hasPrivateFields: publicFields.length < line.fields.length,
      };
    }
    case 'enum':
      return { ...declaration, kind: 'enum', variants: line.variants };
  }
};

// Only a library offers something to another package, and only what its own crate exports.
const isOffered = (params: {
  toolProject: ToolProject;
  crateLine: CrateLine;
  line: DeclarationLine;
}): boolean =>
{
  const rootCrate = params.toolProject.rootCrate;

  return rootCrate.kind === 'library'
    && params.crateLine.crate === rootCrate.name
    && params.line.exported === true;
};

type OfferedLineContext = {
  toolProject: ToolProject;
  crateLine: CrateLine;
  findings: ContractsFindings;
};

const takeOfferedFunction = (context: OfferedLineContext, input: unknown): ContractsLineEffect =>
{
  const line = offeredFunctionLineSchema.safeParse(input);

  if (!line.success)
  {
    return { kind: 'unreadable', cause: buildUnknownFormCause('function') };
  }

  const place = findRootPlace(context.toolProject, line.data.at);

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the function ${line.data.path} at ${line.data.at.file}` };
  }

  const listed = toListedFunction({
    toolProject: context.toolProject,
    crateLine: context.crateLine,
    place: place,
    line: line.data,
  });

  return { kind: 'found', findings: { ...context.findings, functions: [...context.findings.functions, listed] } };
};

const takeOfferedType = (context: OfferedLineContext, input: unknown): ContractsLineEffect =>
{
  const line = knownTypeLineSchema.safeParse(input);

  if (!line.success)
  {
    return { kind: 'unreadable', cause: buildUnknownFormCause('type') };
  }

  if (line.data === null)
  {
    return { kind: 'found', findings: context.findings };
  }

  const place = findRootPlace(context.toolProject, line.data.at);

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the type ${line.data.path} at ${line.data.at.file}` };
  }

  // The line does not say whether a macro wrote the type, so the search for the doc comment tells it by the call.
  const listed = { declaration: toOfferedType(place, line.data), docPlace: toToolFilePlace(line.data.at, place) };

  return { kind: 'found', findings: { ...context.findings, types: [...context.findings.types, listed] } };
};

const countDeclarationLine = (findings: ContractsFindings, line: DeclarationLine): ContractsFindings =>
{
  switch (line.reason)
  {
    case 'function':
      return { ...findings, functionLineCount: findings.functionLineCount + 1 };
    case 'type':
      return { ...findings, typeLineCount: findings.typeLineCount + 1 };
  }
};

const takeDeclarationLine = (params: {
  toolProject: ToolProject;
  findings: ContractsFindings;
  line: DeclarationLine;
}): ContractsLineEffect =>
{
  const crateLine = params.findings.crateLine;

  if (crateLine === null)
  {
    return { kind: 'unreadable', cause: `it names a ${params.line.reason} before a crate` };
  }

  const context: OfferedLineContext = {
    toolProject: params.toolProject,
    crateLine: crateLine,
    findings: countDeclarationLine(params.findings, params.line),
  };

  if (!isOffered({ toolProject: params.toolProject, crateLine: crateLine, line: params.line }))
  {
    return { kind: 'found', findings: context.findings };
  }

  switch (params.line.reason)
  {
    case 'function':
      return takeOfferedFunction(context, params.line);
    case 'type':
      return takeOfferedType(context, params.line);
  }
};

export const buildContractsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functions: [], types: [], functionLineCount: 0, typeLineCount: 0, errors: [] },
    readLine: (findings: ContractsFindings, line): ContractsLineEffect =>
    {
      switch (line.reason)
      {
        case 'crate':
          return { kind: 'found', findings: { ...findings, crateLine: line } };
        case 'function':
        case 'type':
          return takeDeclarationLine({ toolProject: toolProject, findings: findings, line: line });
        case 'error':
          return takeSourceError({ toolProject: toolProject, findings: findings, line: line });
        case 'contracts-finished':
          return { kind: 'ended', end: line };
      }
    },
  });
};

type SortedDeclaration = {
  declaration: Pick<OfferedFunction, 'path' | 'place'>;
};

// The tool lists the declarations of a file in an order of its own.
const sortBySource = <TListed extends SortedDeclaration>(listed: TListed[]): TListed[] =>
{
  const filePaths = [...new Set(listed.map((entry) => entry.declaration.place.path))];
  const filePositions = new Map(filePaths.map((filePath, position) => [filePath, position]));
  const getFilePosition = (entry: TListed): number =>
  {
    return filePositions.get(entry.declaration.place.path) ?? 0;
  };

  return listed.toSorted((left, right) =>
  {
    return getFilePosition(left) - getFilePosition(right)
      || left.declaration.place.line - right.declaration.place.line
      || left.declaration.place.column - right.declaration.place.column
      // Those one macro wrote share its place.
      || compareCodeUnits(left.declaration.path, right.declaration.path);
  });
};

const LIST_CUT_OFF_TEXT = 'the list of contracts was cut off';

// Fails with the fault of the machine or of the tool.
export const readContractsOutcome = (
  run: ContractsRun,
): Result<ContractsOutcomeListed | SourcesRejected | ProjectRunTimedOut, string> =>
{
  if (run.end.kind === 'timed-out')
  {
    return { success: true, value: run.end };
  }

  const findings = run.report.findings;
  const endLine = readReportEnd(run.end, run.report);

  if (!endLine.success)
  {
    return endLine;
  }

  if (endLine.value === null)
  {
    return { success: false, error: LIST_CUT_OFF_TEXT };
  }

  const rejected = readSourcesRejected(findings.errors);

  if (!rejected.success)
  {
    return rejected;
  }

  if (rejected.value !== null)
  {
    return { success: true, value: rejected.value };
  }

  if (endLine.value.functions !== findings.functionLineCount || endLine.value.types !== findings.typeLineCount)
  {
    return { success: false, error: LIST_CUT_OFF_TEXT };
  }

  if (endLine.value.exit_status !== 0)
  {
    return {
      success: false,
      error: endLine.value.message ?? `cargo-rattle exited with the code ${endLine.value.exit_status}`,
    };
  }

  return {
    success: true,
    value: { kind: 'listed', functions: sortBySource(findings.functions), types: sortBySource(findings.types) },
  };
};

// The files that hold the doc comments, each once, as the tool names them.
export const listSourceFilePaths = (listing: ContractsOutcomeListed): string[] =>
{
  const docPlaces = [...listing.functions, ...listing.types].map((listed) => listed.docPlace);

  return [...new Set(docPlaces.flatMap((docPlace) => docPlace === null ? [] : [docPlace.toolFilePath]))];
};

export const addDocComments = (
  listing: ContractsOutcomeListed,
  // Of each path listSourceFilePaths names.
  sourceTexts: Map<string, string>,
): ContractsOutcomeLoaded =>
{
  const linesByFilePath = new Map([...sourceTexts].map(([filePath, sourceText]) =>
  {
    return [filePath, splitSourceLines(sourceText)] as const;
  }));

  const getDocComment = (docPlace: ToolFilePlace | null): ForeignText | null =>
  {
    if (docPlace === null)
    {
      return null;
    }

    const lines = linesByFilePath.get(docPlace.toolFilePath);

    if (lines === undefined)
    {
      throw new Error(`The source file ${docPlace.toolFilePath} was not read.`);
    }

    return foreignTextSchema.nullable().parse(findDocComment(lines, docPlace));
  };

  return {
    kind: 'loaded',
    functions: listing.functions.map(({ declaration, docPlace }) =>
    {
      return { ...declaration, docComment: getDocComment(docPlace) };
    }),
    types: listing.types.map(({ declaration, docPlace }) =>
    {
      return { ...declaration, docComment: getDocComment(docPlace) };
    }),
  };
};
