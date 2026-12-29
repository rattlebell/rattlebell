import type { OfferedClause, OfferedFunction, OfferedType } from '@rattlebell/contract/contracts-document';
import type { Result } from '@rattlebell/contract/errors';
import type { ForeignLine, ForeignText } from '@rattlebell/contract/foreign-text';

import type { ContractsOutcomeLoaded, ProjectRunTimedOut, SourcesRejected } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import {
  compilerPathSchema,
  fieldSchema,
  genericSchema,
  ownerSchema,
  passingSchema,
  typeUseSchema,
  variantSchema,
} from '@rattlebell/contract/contracts-document';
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
import { findDocComment, indexSourceText } from './doc-comments.ts';
import { findSourcePlace } from './tool-project.ts';

// A text that goes into the document as it stands is parsed here by the schema that cleans it. Any other is read as the
// tool wrote it, and passes one of those schemas before it becomes part of the document.

const placeSchema = z.object({ file: z.string(), ...toolPlaceShape });

type LinePlace = z.output<typeof placeSchema>;

// What each `$name` of a text that a macro wrote stands for, by that name.
const macroValuesSchema = z.record(z.string(), z.string());

// The tool writes a variadic parameter with a type of two nulls.
const parameterTypeSchema = z.union([
  typeUseSchema,
  z.object({ written: z.null(), resolved: z.null() }).transform(() => null),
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
    mode: passingSchema,
    type: parameterTypeSchema,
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

const offeredTypeLineSchema = z.discriminatedUnion('kind', [
  z.object({
    ...offeredTypeLineShape,
    kind: z.literal('struct'),
    fields: z.array(fieldSchema.extend({ visibility: z.string() })),
  }),
  z.object({
    ...offeredTypeLineShape,
    kind: z.literal('enum'),
    variants: z.array(variantSchema),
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
  // The file its doc comment is searched in, as the tool names it; null where a macro wrote the declaration, since a
  // comment above the call of the macro is none of it.
  docFilePath: string | null;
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
  lineCounts: Record<DeclarationLine['reason'], number>;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const findRootPlace = (toolProject: ToolProject, toolPlace: LinePlace): OfferedFunction['place'] | null =>
{
  const place = findSourcePlace({
    toolProject: toolProject,
    crateName: toolProject.rootCrate.name,
    toolPlace: toolPlace,
  });

  return place === null
    ? null
    : { path: foreignLineSchema.parse(place.path), line: place.line, column: place.column };
};

const fillMacroValues = (text: string, macroValues: Record<string, string>): ForeignText =>
{
  return foreignTextSchema.parse(text.replaceAll(/\$\w+/gu, (name) => macroValues[name] ?? name));
};

const toOfferedClause = (toolProject: ToolProject, clause: ClauseLine): OfferedClause =>
{
  return {
    keyword: clause.kind,
    name: clause.name,
    text: fillMacroValues(clause.text, clause.values),
    isAboutRawMemory: clause.starred,
    // Also null for one inherited from another crate of the project, since a place names no crate.
    place: clause.at === null ? null : findRootPlace(toolProject, clause.at),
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

// The default of a crate reaches only a function without a clause on its IO, which Rattle names `io`. A mark on the
// function itself holds beside such a clause.
const isUnconfinedFunction = (crateLine: CrateLine, line: OfferedFunctionLine): boolean =>
{
  return line.marks.includes('unconfined')
    || (crateLine.unconfined && !line.clauses.some((clause) => clause.name === 'io'));
};

const toListedFunction = (params: {
  toolProject: ToolProject;
  crateLine: CrateLine;
  place: OfferedFunction['place'];
  line: OfferedFunctionLine;
}): ListedDeclaration<OfferedFunction> =>
{
  const isForeign = params.line.implementation === 'foreign';
  // A foreign function claims only what is written on it.
  const crateMarks = isForeign ? [] : params.crateLine.marks;
  const isTotal = params.line.marks.includes('total')
    || (crateMarks.includes('total') && !params.line.marks.includes('partial'));

  return {
    declaration: {
      path: buildReadablePath(params.line),
      compilerPath: params.line.path,
      name: params.line.name,
      owner: params.line.owner,
      place: params.place,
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
      isPanicFree: isTotal || [...params.line.marks, ...crateMarks].includes('never_panics'),
      isUnconfined: isUnconfinedFunction(params.crateLine, params.line),
      isAssumed: isForeign,
    },
    docFilePath: params.line.from_macro ? null : params.line.at.file,
  };
};

const toOfferedType = (place: OfferedType['place'], line: OfferedTypeLine): WithoutDocComment<OfferedType> =>
{
  const declaration = {
    path: line.path,
    place: place,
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

const takeOfferedLine = <TLine extends { path: string; at: LinePlace; }>(params: {
  toolProject: ToolProject;
  findings: ContractsFindings;
  reason: DeclarationLine['reason'];
  // Gives null for a line of a kind this reader does not know.
  schema: z.ZodType<TLine | null>;
  input: unknown;
  appendLine: (line: TLine, place: OfferedFunction['place']) => ContractsFindings;
}): ContractsLineEffect =>
{
  const line = params.schema.safeParse(params.input);

  if (!line.success)
  {
    return { kind: 'unreadable', cause: buildUnknownFormCause(params.reason) };
  }

  if (line.data === null)
  {
    return { kind: 'found', findings: params.findings };
  }

  const place = findRootPlace(params.toolProject, line.data.at);

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the ${params.reason} ${line.data.path} at ${line.data.at.file}` };
  }

  return { kind: 'found', findings: params.appendLine(line.data, place) };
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

  const reason = params.line.reason;
  const lineCounts = params.findings.lineCounts;
  const findings: ContractsFindings = {
    ...params.findings,
    lineCounts: { ...lineCounts, [reason]: lineCounts[reason] + 1 },
  };

  if (!isOffered({ toolProject: params.toolProject, crateLine: crateLine, line: params.line }))
  {
    return { kind: 'found', findings: findings };
  }

  switch (reason)
  {
    case 'function':
      return takeOfferedLine({
        toolProject: params.toolProject,
        findings: findings,
        reason: reason,
        schema: offeredFunctionLineSchema,
        input: params.line,
        appendLine: (line: OfferedFunctionLine, place) =>
        {
          const listed = toListedFunction({
            toolProject: params.toolProject,
            crateLine: crateLine,
            place: place,
            line: line,
          });

          return { ...findings, functions: [...findings.functions, listed] };
        },
      });
    case 'type':
      return takeOfferedLine({
        toolProject: params.toolProject,
        findings: findings,
        reason: reason,
        schema: knownTypeLineSchema,
        input: params.line,
        appendLine: (line: OfferedTypeLine, place) =>
        {
          // The line does not say whether a macro wrote the type, so the search for the doc comment tells it by the call.
          const listed = { declaration: toOfferedType(place, line), docFilePath: line.at.file };

          return { ...findings, types: [...findings.types, listed] };
        },
      });
  }
};

export const buildContractsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functions: [], types: [], lineCounts: { function: 0, type: 0 }, errors: [] },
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

  if (endLine.value.functions !== findings.lineCounts.function || endLine.value.types !== findings.lineCounts.type)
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
  const docFilePaths = [...listing.functions, ...listing.types].map((listed) => listed.docFilePath);

  return [...new Set(docFilePaths.filter((docFilePath) => docFilePath !== null))];
};

export const addDocComments = (
  listing: ContractsOutcomeListed,
  // Of each path listSourceFilePaths names.
  sourceTexts: Map<string, string>,
): ContractsOutcomeLoaded =>
{
  const sourcesByFilePath = new Map([...sourceTexts].map(([filePath, sourceText]) =>
  {
    return [filePath, indexSourceText(sourceText)] as const;
  }));

  const getDocComment = (docFilePath: string | null, place: OfferedFunction['place']): ForeignText | null =>
  {
    if (docFilePath === null)
    {
      return null;
    }

    const source = sourcesByFilePath.get(docFilePath);

    if (source === undefined)
    {
      throw new Error(`The source file ${docFilePath} was not read.`);
    }

    return foreignTextSchema.nullable().parse(findDocComment(source, place));
  };

  return {
    kind: 'loaded',
    functions: listing.functions.map(({ declaration, docFilePath }) =>
    {
      return { ...declaration, docComment: getDocComment(docFilePath, declaration.place) };
    }),
    types: listing.types.map(({ declaration, docFilePath }) =>
    {
      return { ...declaration, docComment: getDocComment(docFilePath, declaration.place) };
    }),
  };
};
