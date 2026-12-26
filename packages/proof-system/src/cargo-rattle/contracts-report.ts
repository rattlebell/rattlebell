import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ContractClause, ContractsOutcome, FunctionContract, SourceError } from '../proof-system.ts';
import type { ToolLineEffect, ToolReport, ToolReportReader } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { z } from 'zod';

import { toSourcesRejected } from './build-answer.ts';
import {
  buildReportReader,
  readCrateName,
  takeSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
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

type ClauseLine = z.infer<typeof clauseSchema>;

const crateLineSchema = z.object({
  reason: z.literal('crate'),
  crate: z.string(),
  marks: z.array(z.string()),
});

const functionLineSchema = z.object({
  reason: z.literal('function'),
  path: z.string(),
  at: placeSchema,
  header: z.string(),
  exported: z.boolean(),
  // A text, since a newer tool can know more of them.
  implementation: z.string(),
  marks: z.array(z.string()),
  parameters: z.array(z.object({
    name: z.string().nullable(),
    mode: z.enum(['value', 'shared', 'mutable', 'pinned', 'variadic']),
    type: typeSchema,
  })),
  result: typeSchema,
  clauses: z.array(clauseSchema),
  clauses_complete: z.boolean(),
});

type FunctionLine = z.infer<typeof functionLineSchema>;

const contractsFinishedLineSchema = z.object({
  reason: z.literal('contracts-finished'),
  exit_status: z.number().int(),
  functions: z.number().int().nonnegative(),
  message: z.string().nullable(),
});

const contractsLineSchema = z.discriminatedUnion('reason', [
  crateLineSchema,
  functionLineSchema,
  toolErrorLineSchema,
  contractsFinishedLineSchema,
]);

type ContractsFindings = {
  // The crate the next functions belong to, as the tool names it; null before the first one.
  crate: { toolName: string; marks: string[]; } | null;
  functions: FunctionContract[];
  // Those the project does not hold among them.
  functionLineCount: number;
  errors: SourceError[];
};

type ContractsEnd = {
  exitStatus: number;
  functionLineCount: number;
  message: string | null;
};

type ContractsReport = ToolReport<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const toContractClause = (crateName: PackageName, clause: ClauseLine): ContractClause =>
{
  return {
    keyword: clause.kind,
    name: clause.name,
    text: clause.text.replaceAll(/\$\w+/gu, (name) => clause.values[name] ?? name),
    isAboutRawMemory: clause.starred,
    // Also null for one inherited from another crate of the project, since a place names no crate.
    place: clause.at === null ? null : findSourcePlace(crateName, clause.at),
  };
};

const toFunctionContract = (params: {
  crateName: PackageName;
  crateMarks: string[];
  place: SourcePlace;
  line: FunctionLine;
}): FunctionContract =>
{
  const line = params.line;
  const isTotal = line.marks.includes('total')
    || (params.crateMarks.includes('total') && !line.marks.includes('partial'));

  return {
    crateName: params.crateName,
    path: line.path,
    place: params.place,
    signature: line.header,
    parameters: line.parameters.map((parameter) =>
    {
      return { name: parameter.name, passing: parameter.mode, type: parameter.type };
    }),
    resultType: line.result,
    clauses: line.clauses.map((clause) => toContractClause(params.crateName, clause)),
    isComplete: line.clauses_complete,
    isTotal: isTotal,
    // The mark total says it too.
    isPanicFree: isTotal || [...line.marks, ...params.crateMarks].includes('never_panics'),
    isAssumed: line.implementation === 'foreign',
    isExported: line.exported,
  };
};

// The compiler writes the functions of an allocator into each program, and the generated program is none of the project.
const isOutsideSources = (toolProject: ToolProject, toolCrateName: string, functionPath: string): boolean =>
{
  const isGenerated = toolCrateName === toolProject.programName && toolCrateName !== toolProject.rootCrate.name;

  return isGenerated || functionPath.startsWith(`${toolProject.programName}::__default_allocator::`);
};

const takeFunctionLine = (
  toolProject: ToolProject,
  findings: ContractsFindings,
  line: FunctionLine,
): ContractsLineEffect =>
{
  if (findings.crate === null)
  {
    return { kind: 'unreadable', cause: `it names the function ${line.path} before a crate` };
  }

  const counted: ContractsFindings = { ...findings, functionLineCount: findings.functionLineCount + 1 };

  if (isOutsideSources(toolProject, findings.crate.toolName, line.path))
  {
    return { kind: 'found', findings: counted };
  }

  const crateName = readCrateName(toolProject, findings.crate.toolName);

  if (!crateName.success)
  {
    return { kind: 'unreadable', cause: crateName.error };
  }

  const place = findSourcePlace(crateName.value, line.at);

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the function ${line.path} at ${line.at.file}` };
  }

  const functionContract = toFunctionContract({
    crateName: crateName.value,
    crateMarks: findings.crate.marks,
    place: place,
    line: line,
  });

  return { kind: 'found', findings: { ...counted, functions: [...findings.functions, functionContract] } };
};

export const buildContractsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crate: null, functions: [], functionLineCount: 0, errors: [] },
    readLine: (findings: ContractsFindings, line): ContractsLineEffect =>
    {
      switch (line.reason)
      {
        case 'crate':
          return {
            kind: 'found',
            findings: { ...findings, crate: { toolName: line.crate, marks: line.marks } },
          };
        case 'function':
          return takeFunctionLine(toolProject, findings, line);
        case 'error':
          return takeSourceError({ toolProject: toolProject, findings: findings, line: line });
        case 'contracts-finished':
          return {
            kind: 'ended',
            end: { exitStatus: line.exit_status, functionLineCount: line.functions, message: line.message },
          };
      }
    },
  });
};

// The tool lists the functions of a file in an order of its own.
const sortBySource = (functions: FunctionContract[]): FunctionContract[] =>
{
  const filePaths = [...new Set(functions.map((entry) => `${entry.crateName}/${entry.place.path}`))];
  const filePositions = new Map(filePaths.map((filePath, position) => [filePath, position]));
  const getFilePosition = (entry: FunctionContract): number =>
  {
    return filePositions.get(`${entry.crateName}/${entry.place.path}`) ?? 0;
  };

  return functions.toSorted((left, right) =>
  {
    return getFilePosition(left) - getFilePosition(right)
      || left.place.line - right.place.line
      || left.place.column - right.place.column
      // Those one macro wrote share its place.
      || compareCodeUnits(left.path, right.path);
  });
};

// Fails with the fault of the machine or of the tool.
export const readContractsOutcome = (report: ContractsReport): Result<ContractsOutcome, string> =>
{
  if (report.unreadableCause !== null)
  {
    return { success: false, error: `the output of cargo-rattle cannot be read: ${report.unreadableCause}` };
  }

  const rejected = toSourcesRejected(report.findings.errors);

  if (rejected !== null)
  {
    return { success: true, value: rejected };
  }

  if (report.end === null || report.end.functionLineCount !== report.findings.functionLineCount)
  {
    return { success: false, error: 'the list of contracts was cut off' };
  }

  if (report.end.exitStatus !== 0)
  {
    return {
      success: false,
      error: report.end.message ?? `cargo-rattle exited with the code ${report.end.exitStatus}`,
    };
  }

  return { success: true, value: { kind: 'loaded', functions: sortBySource(report.findings.functions) } };
};
