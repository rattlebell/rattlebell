import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import type { FunctionsOutcome, SourceFunction, SourceRange } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { z } from 'zod';

import { readContractsRun, sortBySource } from './contracts-run.ts';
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

const crateLineSchema = z.object({
  reason: z.literal('crate'),
  crate: z.string(),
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
  from_macro: z.boolean(),
  result: typeSchema,
  clauses: z.array(z.unknown()),
  // False where a clause it inherits could not be read.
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
  // Of the root and its programs.
  functions: SourceFunction[];
  // Of every crate, also those the sources do not hold.
  functionLineCount: number;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const toBodyRange = (line: FunctionLine): SourceRange | null =>
{
  // The range counts in the file of the function, so one in another file says nothing.
  return line.body === null || line.body.file !== line.at.file
    ? null
    : { startByte: line.body.byte_start, endByte: line.body.byte_end };
};

const toSourceFunction = (place: SourcePlace, line: FunctionLine): SourceFunction =>
{
  return {
    path: line.path,
    proofName: line.antt.name,
    place: place,
    body: toBodyRange(line),
    isConst: line.const,
    // The compiler gives a main without a written type that of its exit code, which its body does not answer.
    resultType: line.result.written === null ? '()' : line.result.resolved,
    hasContract: line.clauses.length > 0 || !line.clauses_complete,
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

  // A dependency has a proof of its own to answer for, while a program answers under the name of the root.
  if (crateName.value !== params.toolProject.rootCrate.name)
  {
    return { kind: 'found', findings: counted };
  }

  const sourceFunction = toSourceFunction(place, params.line);

  return { kind: 'found', findings: { ...counted, functions: [...counted.functions, sourceFunction] } };
};

export const buildFunctionsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functions: [], functionLineCount: 0, errors: [] },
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

const isWholeList = (findings: ContractsFindings, end: ContractsEnd): boolean =>
{
  return end.functions === findings.functionLineCount;
};

// Fails with the fault of the machine or of the tool.
export const readFunctionsOutcome = (run: ContractsRun): Result<FunctionsOutcome, string> =>
{
  const contracts = readContractsRun(run, isWholeList);

  if (!contracts.success)
  {
    return contracts;
  }

  if (contracts.value.kind !== 'whole')
  {
    return { success: true, value: contracts.value };
  }

  const functions = sortBySource(contracts.value.findings.functions, (sourceFunction) => sourceFunction);

  return { success: true, value: { kind: 'loaded', functions: functions } };
};
