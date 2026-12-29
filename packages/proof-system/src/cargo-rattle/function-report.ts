import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { ContractClause, FunctionContract, FunctionsOutcome, SourceRange } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { z } from 'zod';

import { readSourcesRejected } from './build-answer.ts';
import {
  buildReportReader,
  readPackageName,
  readReportEnd,
  takeSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
} from './diagnostic-lines.ts';
import { sortBySource } from './source-order.ts';
import { findSourcePlace } from './tool-project.ts';

const placeSchema = z.object({ file: z.string(), ...toolPlaceShape });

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
  result: z.object({ written: z.string().nullable(), resolved: z.string() }),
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
  // An entry for each package of the project, in its order, with the functions of each of its crates.
  functionsByPackage: Map<PackageName, FunctionContract[]>;
  // Those the project does not hold among them.
  functionLineCount: number;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

const toContractClause = (params: {
  toolProject: ToolProject;
  packageName: PackageName;
  clause: ClauseLine;
}): ContractClause =>
{
  const clause = params.clause;

  return {
    keyword: clause.kind,
    name: clause.name,
    text: clause.text.replaceAll(/\$\w+/gu, (name) => clause.values[name] ?? name),
    isAboutRawMemory: clause.starred,
    // Also null for one inherited from another package of the project, since a place names no package.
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
  packageName: PackageName;
  place: SourcePlace;
  line: FunctionLine;
}): FunctionContract =>
{
  return {
    crateName: params.packageName,
    path: params.line.path,
    proofName: params.line.antt.name,
    place: params.place,
    body: toBodyRange(params.line),
    isConst: params.line.const,
    signature: params.line.header,
    resultType: params.line.result,
    clauses: params.line.clauses.map((clause) =>
    {
      return toContractClause({ toolProject: params.toolProject, packageName: params.packageName, clause: clause });
    }),
    isComplete: params.line.clauses_complete,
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

  const packageName = readPackageName(params.toolProject, crateLine.crate);

  if (!packageName.success)
  {
    return { kind: 'unreadable', cause: packageName.error };
  }

  const place = findSourcePlace({
    toolProject: params.toolProject,
    packageName: packageName.value,
    toolPlace: params.line.at,
  });

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places the function ${params.line.path} at ${params.line.at.file}` };
  }

  const functionContract = toFunctionContract({
    toolProject: params.toolProject,
    packageName: packageName.value,
    place: place,
    line: params.line,
  });

  const packageFunctions = counted.functionsByPackage.get(packageName.value) ?? [];
  const functionsByPackage = new Map(counted.functionsByPackage)
    .set(packageName.value, [...packageFunctions, functionContract]);

  return { kind: 'found', findings: { ...counted, functionsByPackage: functionsByPackage } };
};

export const buildFunctionsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  const noFunctions = new Map(toolProject.packages.map((entry) => [entry.name, []]));

  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functionsByPackage: noFunctions, functionLineCount: 0, errors: [] },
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

  const functions = [...findings.functionsByPackage.values()].flatMap((packageFunctions) =>
  {
    return sortBySource(packageFunctions, (functionContract) => functionContract);
  });

  return { success: true, value: { kind: 'loaded', functions: functions } };
};
