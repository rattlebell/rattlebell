import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ContractClause, FunctionContract, FunctionsOutcome, SourceRange } from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { CrateLine } from './function-marks.ts';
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
} from './diagnostic-lines.ts';
import { crateLineSchema, isForeignCode, readFunctionIo } from './function-marks.ts';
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

type ListedFunction = {
  contract: FunctionContract;
  // The main function whose allocator it may be a part of, by its form; null for any other function.
  allocatedMainPath: string | null;
};

type ContractsFindings = {
  // The crate the next functions belong to; null before the first one.
  crateLine: CrateLine | null;
  // An entry for each crate of the project, in its order.
  functionsByCrate: Map<PackageName, ListedFunction[]>;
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
  crateLine: CrateLine;
  place: SourcePlace;
  line: FunctionLine;
}): FunctionContract =>
{
  return {
    crateName: params.crateName,
    path: params.line.path,
    proofName: params.line.antt.name,
    place: params.place,
    body: toBodyRange(params.line),
    isConst: params.line.const,
    signature: params.line.header,
    resultType: params.line.result,
    clauses: params.line.clauses.map((clause) =>
    {
      return toContractClause({ toolProject: params.toolProject, crateName: params.crateName, clause: clause });
    }),
    isComplete: params.line.clauses_complete,
    io: readFunctionIo(params.crateLine, params.line),
    isAssumed: params.line.implementation === 'foreign',
    isForeignCode: isForeignCode(params.line),
    isExported: params.line.exported,
  };
};

// The compiler writes the functions of an allocator, by a macro of its own, into each crate with a main function.
const hasAllocatorForm = (crateLine: CrateLine, line: FunctionLine): boolean =>
{
  return line.from_macro
    && line.path.startsWith(`${crateLine.crate}::__default_allocator::unnamed-definition-`)
    && !isForeignCode(line)
    && line.marks.length === 0
    && line.clauses.length === 0;
};

// A package can write functions of the same form into a module it names so itself, which must not hide them. Those of
// the compiler stand at the place of the main function, which a macro of the package shares only where it writes main.
const removeCompilerFunctions = (crateFunctions: ListedFunction[]): FunctionContract[] =>
{
  const placeByPath = new Map(crateFunctions.map((entry) => [entry.contract.path, entry.contract.place]));

  return crateFunctions
    .filter((entry) =>
    {
      const mainPlace = entry.allocatedMainPath === null ? undefined : placeByPath.get(entry.allocatedMainPath);
      const place = entry.contract.place;

      return mainPlace?.path !== place.path || mainPlace.line !== place.line || mainPlace.column !== place.column;
    })
    .map((entry) => entry.contract);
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
    crateLine: crateLine,
    place: place,
    line: params.line,
  });

  const listed: ListedFunction = {
    contract: functionContract,
    allocatedMainPath: hasAllocatorForm(crateLine, params.line) ? `${crateLine.crate}::main` : null,
  };
  const crateFunctions = params.findings.functionsByCrate.get(crateName.value) ?? [];
  const functionsByCrate = new Map(params.findings.functionsByCrate)
    .set(crateName.value, [...crateFunctions, listed]);

  return {
    kind: 'found',
    findings: {
      ...params.findings,
      functionsByCrate: functionsByCrate,
      functionLineCount: params.findings.functionLineCount + 1,
    },
  };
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

// Fails with the fault of the machine or of the tool. The digest is the one of the sources the run read.
export const readFunctionsOutcome = (
  run: ContractsRun,
  proofInputDigest: Integrity,
): Result<FunctionsOutcome, string> =>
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

  const functions = [...findings.functionsByCrate.values()].flatMap((crateFunctions) =>
  {
    return sortBySource(removeCompilerFunctions(crateFunctions));
  });

  return { success: true, value: { kind: 'loaded', functions: functions, proofInputDigest: proofInputDigest } };
};
