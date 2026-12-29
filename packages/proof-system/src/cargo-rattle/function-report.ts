import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ContractClause, FunctionContract, FunctionsOutcome, SourceRange } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { z } from 'zod';

import { readSourcesRejected } from './build-answer.ts';
import {
  buildReportReader,
  readCrateName,
  readReportEnd,
  takeSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
  variadicTypeSchema,
} from './diagnostic-lines.ts';
import { findSourcePlace } from './tool-project.ts';

const placeSchema = z.object({ file: z.string(), ...toolPlaceShape });

const typeSchema = z.object({ written: z.string().nullable(), resolved: z.string() });

const clauseSchema = z.object({
  kind: z.string(),
  name: z.string().nullable(),
  text: z.string(),
  // What each `$name` of a text that a macro wrote stands for, by that name.
  values: z.record(z.string(), z.string()),
  starred: z.boolean(),
  at: placeSchema.nullable(),
});

type ClauseLine = z.output<typeof clauseSchema>;

const crateLineSchema = z.object({
  reason: z.literal('crate'),
  crate: z.string(),
  marks: z.array(z.string()),
});

type CrateLine = z.output<typeof crateLineSchema>;

const functionLineSchema = z.object({
  reason: z.literal('function'),
  path: z.string(),
  at: placeSchema,
  // null for a function with no body in the source, or one a macro wrote.
  body: z.object({
    file: z.string(),
    byte_start: z.number().int().nonnegative(),
    byte_end: z.number().int().nonnegative(),
  }).nullable(),
  // How the proofs name it.
  antt: z.object({ name: z.string() }),
  const: z.boolean(),
  header: z.string(),
  from_macro: z.boolean(),
  exported: z.boolean(),
  // A text, since a newer tool can know more of them.
  implementation: z.string(),
  marks: z.array(z.string()),
  parameters: z.array(z.object({
    name: z.string().nullable(),
    mode: z.enum(['value', 'shared', 'mutable', 'pinned', 'variadic']),
    type: z.union([typeSchema, variadicTypeSchema]),
  })),
  result: typeSchema,
  clauses: z.array(clauseSchema),
  clauses_complete: z.boolean(),
});

type FunctionLine = z.output<typeof functionLineSchema>;

const contractsFinishedLineSchema = z.object({
  reason: z.literal('contracts-finished'),
  exit_status: z.number().int(),
  // How many lines name a function.
  functions: z.number().int().nonnegative(),
  message: z.string().nullable(),
});

type ContractsEnd = z.output<typeof contractsFinishedLineSchema>;

const contractsLineSchema = z.discriminatedUnion('reason', [
  crateLineSchema,
  functionLineSchema,
  toolErrorLineSchema,
  contractsFinishedLineSchema,
]);

type ContractsFindings = {
  // The crate the next functions belong to; null before the first one.
  crateLine: CrateLine | null;
  // An entry for each crate of the project, in its order.
  functionsByCrate: Map<PackageName, FunctionContract[]>;
  // Those the project does not hold among them.
  functionLineCount: number;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const toContractClause = (params: {
  toolProject: ToolProject;
  crateName: PackageName;
  clause: ClauseLine;
}): ContractClause =>
{
  const clause = params.clause;

  return {
    keyword: clause.kind,
    name: clause.name,
    text: clause.text.replaceAll(/\$\w+/gu, (name) => clause.values[name] ?? name),
    isAboutRawMemory: clause.starred,
    // Also null for one inherited from another crate of the project, since a place names no crate.
    place: clause.at === null ? null : findSourcePlace({ ...params, toolPlace: clause.at }),
  };
};

const toBodyRange = (line: FunctionLine): SourceRange | null =>
{
  // The range counts in the file of the function, so one in another file says nothing.
  return line.body === null || line.body.file !== line.at.file
    ? null
    : { startByte: line.body.byte_start, endByte: line.body.byte_end };
};

const toFunctionContract = (params: {
  toolProject: ToolProject;
  crateName: PackageName;
  crateMarks: string[];
  place: SourcePlace;
  line: FunctionLine;
}): FunctionContract =>
{
  const isTotal = params.line.marks.includes('total')
    || (params.crateMarks.includes('total') && !params.line.marks.includes('partial'));

  return {
    crateName: params.crateName,
    path: params.line.path,
    proofName: params.line.antt.name,
    place: params.place,
    body: toBodyRange(params.line),
    isConst: params.line.const,
    signature: params.line.header,
    parameters: params.line.parameters.map((parameter) =>
    {
      return { name: parameter.name, passing: parameter.mode, type: parameter.type };
    }),
    resultType: params.line.result,
    clauses: params.line.clauses.map((clause) =>
    {
      return toContractClause({ toolProject: params.toolProject, crateName: params.crateName, clause: clause });
    }),
    isComplete: params.line.clauses_complete,
    isTotal: isTotal,
    // The mark total says it too.
    isPanicFree: isTotal || [...params.line.marks, ...params.crateMarks].includes('never_panics'),
    isAssumed: params.line.implementation === 'foreign',
    isExported: params.line.exported,
  };
};

// The compiler writes the functions of an allocator, by a macro of its own, into each crate with a main function.
const isOutsideSources = (toolCrateName: string, line: FunctionLine): boolean =>
{
  return line.from_macro && line.path.startsWith(`${toolCrateName}::__default_allocator::`);
};

const takeFunctionLine = (params: {
  toolProject: ToolProject;
  findings: ContractsFindings;
  line: FunctionLine;
}): ContractsLineEffect =>
{
  const crateLine = params.findings.crateLine;

  if (crateLine === null)
  {
    return { kind: 'unreadable', cause: `it names the function ${params.line.path} before a crate` };
  }

  const counted: ContractsFindings = {
    ...params.findings,
    functionLineCount: params.findings.functionLineCount + 1,
  };

  if (isOutsideSources(crateLine.crate, params.line))
  {
    return { kind: 'found', findings: counted };
  }

  const crateName = readCrateName(params.toolProject, crateLine.crate);

  if (!crateName.success)
  {
    return { kind: 'unreadable', cause: crateName.error };
  }

  const place = findSourcePlace({
    toolProject: params.toolProject,
    crateName: crateName.value,
    toolPlace: params.line.at,
  });

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the function ${params.line.path} at ${params.line.at.file}` };
  }

  const functionContract = toFunctionContract({
    toolProject: params.toolProject,
    crateName: crateName.value,
    crateMarks: crateLine.marks,
    place: place,
    line: params.line,
  });

  const crateFunctions = counted.functionsByCrate.get(crateName.value) ?? [];
  const functionsByCrate = new Map(counted.functionsByCrate)
    .set(crateName.value, [...crateFunctions, functionContract]);

  return { kind: 'found', findings: { ...counted, functionsByCrate: functionsByCrate } };
};

export const buildFunctionsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  const noFunctions = new Map(toolProject.crates.map((crate) => [crate.name, []]));

  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functionsByCrate: noFunctions, functionLineCount: 0, errors: [] },
    readLine: (findings: ContractsFindings, line): ContractsLineEffect =>
    {
      switch (line.reason)
      {
        case 'crate':
          return { kind: 'found', findings: { ...findings, crateLine: line } };
        case 'function':
          return takeFunctionLine({ toolProject: toolProject, findings: findings, line: line });
        case 'error':
          return takeSourceError({ toolProject: toolProject, findings: findings, line: line });
        case 'contracts-finished':
          return { kind: 'ended', end: line };
      }
    },
  });
};

// The tool lists the functions of a file in an order of its own.
const sortBySource = (crateFunctions: FunctionContract[]): FunctionContract[] =>
{
  const filePaths = [...new Set(crateFunctions.map((entry) => entry.place.path))];
  const filePositions = new Map(filePaths.map((filePath, position) => [filePath, position]));
  const getFilePosition = (entry: FunctionContract): number =>
  {
    return filePositions.get(entry.place.path) ?? 0;
  };

  return crateFunctions.toSorted((left, right) =>
  {
    return getFilePosition(left) - getFilePosition(right)
      || left.place.line - right.place.line
      || left.place.column - right.place.column
      // Those one macro wrote share its place.
      || compareCodeUnits(left.path, right.path);
  });
};

const LIST_CUT_OFF_TEXT = 'the list of contracts was cut off';

// Fails with the fault of the machine or of the tool.
export const readFunctionsOutcome = (run: ContractsRun): Result<FunctionsOutcome, string> =>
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

  if (endLine.value.functions !== findings.functionLineCount)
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

  const functions = [...findings.functionsByCrate.values()].flatMap(sortBySource);

  return { success: true, value: { kind: 'loaded', functions: functions } };
};
