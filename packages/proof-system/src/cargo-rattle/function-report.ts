import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type {
  CrateFunction,
  CrateFunctionsOutcome,
  FunctionsOutcome,
  ProjectRunUnanswered,
  SourceFunction,
  SourceRange,
} from '../proof-system.ts';
import type { ToolLineEffect, ToolReportReader, ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';
import type { CrateLine } from './function-marks.ts';
import type { ToolProject } from './tool-project.ts';

import { z } from 'zod';

import { readContractsRun, sortBySource } from './contracts-run.ts';
import {
  buildReportReader,
  readPackageName,
  takeSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
} from './diagnostic-lines.ts';
import { crateLineSchema, isForeignCode, readFunctionIo } from './function-marks.ts';
import { findSourcePlace } from './tool-project.ts';

const placeSchema = z.object({ file: z.string(), ...toolPlaceShape });

const typeSchema = z.object({ written: z.string().nullable(), resolved: z.string() });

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
  // A text, since a newer tool can know more of them.
  implementation: z.string(),
  marks: z.array(z.string()),
  result: typeSchema,
  clauses: z.array(z.object({ name: z.string().nullable() })),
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

type ListedFunction = {
  // The one its crate belongs to.
  packageName: PackageName;
  crateLine: CrateLine;
  line: FunctionLine;
  place: SourcePlace;
};

// A run lists tens of thousands of functions, so a further one copies none of those before it.
type ListedFunctionChain = {
  last: ListedFunction;
  previous: ListedFunctionChain | null;
};

type ContractsFindings = {
  // The crate the next functions belong to; null before the first one.
  crateLine: CrateLine | null;
  // Of every crate, also those the sources do not hold; null before the first one.
  functions: ListedFunctionChain | null;
  errors: ToolSourceError[];
};

type ContractsRun = ToolReportRun<ContractsFindings, ContractsEnd>;

type ContractsLineEffect = ToolLineEffect<ContractsFindings, ContractsEnd>;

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

  const listed: ListedFunction = {
    packageName: packageName.value,
    crateLine: crateLine,
    line: params.line,
    place: place,
  };

  return {
    kind: 'found',
    findings: { ...params.findings, functions: { last: listed, previous: params.findings.functions } },
  };
};

export const buildFunctionsReportReader = (
  toolProject: ToolProject,
): ToolReportReader<ContractsFindings, ContractsEnd> =>
{
  return buildReportReader({
    schema: contractsLineSchema,
    noFindings: { crateLine: null, functions: null, errors: [] },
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

// The compiler writes the functions of an allocator, by a macro of its own, into each crate with a main function.
const hasAllocatorForm = (listed: ListedFunction): boolean =>
{
  return listed.line.from_macro
    && listed.line.path.startsWith(`${listed.crateLine.crate}::__default_allocator::unnamed-definition-`)
    && !isForeignCode(listed.line)
    && listed.line.marks.length === 0
    && listed.line.clauses.length === 0;
};

const isSamePlace = (left: SourcePlace, right: SourcePlace): boolean =>
{
  return left.path === right.path && left.line === right.line && left.column === right.column;
};

// A package can write functions of the same form into a module it names so itself, which must not hide them. Those of
// the compiler stand at the place of the main function, which a macro of the package shares only where it writes main.
const removeCompilerFunctions = (packageFunctions: ListedFunction[]): ListedFunction[] =>
{
  const placeByPath = new Map(packageFunctions.map((listed) => [listed.line.path, listed.place]));

  return packageFunctions.filter((listed) =>
  {
    const mainPlace = hasAllocatorForm(listed) ? (placeByPath.get(`${listed.crateLine.crate}::main`) ?? null) : null;

    return mainPlace === null || !isSamePlace(mainPlace, listed.place);
  });
};

// Those of one package that its sources hold, in the order of its sources.
const listPackageFunctions = (functions: ListedFunction[], packageName: PackageName): ListedFunction[] =>
{
  const packageFunctions = functions.filter((listed) => listed.packageName === packageName);

  return sortBySource(
    removeCompilerFunctions(packageFunctions),
    (listed) => ({ path: listed.line.path, place: listed.place }),
  );
};

// In the order of the lines.
const listFoundFunctions = (findings: ContractsFindings): ListedFunction[] =>
{
  const functions: ListedFunction[] = [];

  for (let chain = findings.functions; chain !== null; chain = chain.previous)
  {
    functions.push(chain.last);
  }

  return functions.toReversed();
};

const isWholeList = (findings: ContractsFindings, end: ContractsEnd): boolean =>
{
  return end.functions === listFoundFunctions(findings).length;
};

// Fails with the fault of the machine or of the tool.
const readLoadedOutcome = <TLoaded>(
  run: ContractsRun,
  toLoaded: (functions: ListedFunction[]) => TLoaded,
): Result<TLoaded | ProjectRunUnanswered, string> =>
{
  const contracts = readContractsRun(run, isWholeList);

  if (!contracts.success)
  {
    return contracts;
  }

  return {
    success: true,
    value: contracts.value.kind === 'whole' ? toLoaded(listFoundFunctions(contracts.value.findings)) : contracts.value,
  };
};

const toBodyRange = (line: FunctionLine): SourceRange | null =>
{
  // The range counts in the file of the function, so one in another file says nothing.
  return line.body === null || line.body.file !== line.at.file
    ? null
    : { startByte: line.body.byte_start, endByte: line.body.byte_end };
};

const toSourceFunction = (listed: ListedFunction): SourceFunction =>
{
  const line = listed.line;

  return {
    path: line.path,
    proofName: line.antt.name,
    place: listed.place,
    body: toBodyRange(line),
    isConst: line.const,
    // The compiler gives a main without a written type that of its exit code, which its body does not answer.
    resultType: line.result.written === null ? '()' : line.result.resolved,
    hasContract: line.clauses.length > 0 || !line.clauses_complete,
  };
};

// A dependency has a proof of its own to answer for, while a program and an internal crate answer under the name of the
// root.
export const readFunctionsOutcome = (run: ContractsRun, toolProject: ToolProject): Result<FunctionsOutcome, string> =>
{
  return readLoadedOutcome(run, (functions) =>
  {
    return {
      kind: 'loaded',
      functions: listPackageFunctions(functions, toolProject.rootPackage.name).map(toSourceFunction),
    };
  });
};

const toCrateFunction = (listed: ListedFunction): CrateFunction =>
{
  return {
    crateName: listed.packageName,
    path: listed.line.path,
    place: listed.place,
    io: readFunctionIo(listed.crateLine, listed.line),
    isForeignCode: isForeignCode(listed.line),
    isComplete: listed.line.clauses_complete,
  };
};

// The digest is the one of the sources the run read.
export const readCrateFunctionsOutcome = (
  run: ContractsRun,
  project: { toolProject: ToolProject; proofInputDigest: Integrity; },
): Result<CrateFunctionsOutcome, string> =>
{
  return readLoadedOutcome(run, (functions) =>
  {
    return {
      kind: 'loaded',
      functions: project.toolProject.packages.flatMap((entry) =>
      {
        return listPackageFunctions(functions, entry.name).map(toCrateFunction);
      }),
      proofInputDigest: project.proofInputDigest,
    };
  });
};
