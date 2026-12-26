import type { SourcePlace, UnprovedGoal } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';

import type { SourceError } from '../proof-system.ts';
import type { ToolErrorLine, ToolLineEffect, ToolReport, ToolReportReader } from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { CHECK_GOAL_MAX_COUNT } from '@rattlebell/contract/limits';
import { cutGoalMessage, cutMessage, toReportedName } from '@rattlebell/contract/reported-text';
import { z } from 'zod';

import {
  buildReportReader,
  readCrateName,
  readSourceError,
  toolErrorLineSchema,
  toolPlaceShape,
} from './diagnostic-lines.ts';
import { findAnsweringCrateName, findSourcePlace } from './tool-project.ts';

const goalLineSchema = z.object({
  reason: z.literal('goal'),
  crate: z.string(),
  declaration: z.string(),
  name: z.string(),
  message: z.string(),
  file: z.string(),
  ...toolPlaceShape,
});

type GoalLine = z.infer<typeof goalLineSchema>;

const proveFinishedLineSchema = z.object({
  reason: z.literal('prove-finished'),
  // A text, since a newer tool can know more verdicts.
  verdict: z.string(),
  exit_status: z.number().int(),
  goals: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  message: z.string().nullable(),
  assumed: z.array(z.string()).default([]),
  assumed_may_lack: z.boolean().default(false),
  alone: z.array(z.string()).default([]),
});

const proveLineSchema = z.discriminatedUnion('reason', [goalLineSchema, toolErrorLineSchema, proveFinishedLineSchema]);

// What the tool holds against one crate.
export type CrateFindings = {
  // The first error that is neither about foreign code, nor about an included file, nor a bug of the compiler.
  rejection: { message: string; place: SourcePlace | null; } | null;
  // Whether it cannot read a file the code includes. A proof sees the sources alone, so the file may still be there.
  lacksIncludedFile: boolean;
  // The first error the compiler calls a bug of its own.
  compilerFault: string | null;
  // The first ones, within the bound of the contract.
  goals: UnprovedGoal[];
  goalCount: number;
  // The functions of another language its errors name.
  foreignFunctionNames: string[];
};

export type ProveFindings = {
  // Without the crates the tool holds nothing against.
  crates: Map<PackageName, CrateFindings>;
  goalLineCount: number;
  // The warnings among them, as the tool counts.
  errorLineCount: number;
};

export type ProveEnd = {
  verdict: string;
  exitStatus: number;
  message: string | null;
  goalLineCount: number;
  errorLineCount: number;
  assumedFunctionNames: string[];
  // Whether the program may have foreign functions the tool did not see.
  mayLackAssumed: boolean;
  // The libraries it proved as a part of no program.
  aloneCrateNames: string[];
};

export type ProveReport = ToolReport<ProveFindings, ProveEnd>;

const noFindings: CrateFindings = {
  rejection: null,
  lacksIncludedFile: false,
  compilerFault: null,
  goals: [],
  goalCount: 0,
  foreignFunctionNames: [],
};

const saveCrateFindings = (
  crates: ProveFindings['crates'],
  crateName: PackageName,
  change: (findings: CrateFindings) => CrateFindings,
): ProveFindings['crates'] =>
{
  return new Map(crates).set(crateName, change(crates.get(crateName) ?? noFindings));
};

// The two texts by which the compiler refuses a proof for a function of another language. The conformance spec holds
// them against a real release.
const FOREIGN_CALL_PATTERNS = [
  /^the program needs `([^`]+)`, which is foreign or which its crate's theorem leaves out$/u,
  /^a proved function uses `([^`]+)`, which is foreign and unsafe$/u,
];

// The line of the compiler that names the crate whose function calls the foreign one.
const FOREIGN_USER_PATTERN = /^ {4}`([^`]+)` uses it/mu;

const COMPILER_FAULT_PREFIX = 'compiler bug';

// How the compiler refuses an include_str! or an include_bytes! whose file it cannot read. The conformance spec holds it
// against a real release.
const INCLUDE_REFUSED_PREFIX = '`include_str!` needs a UTF-8 file, and `include_bytes!` any file';

const findForeignFunctionName = (message: string): string | null =>
{
  for (const pattern of FOREIGN_CALL_PATTERNS)
  {
    const functionName = pattern.exec(message)?.[1];

    if (functionName !== undefined)
    {
      return functionName;
    }
  }

  return null;
};

// The tool names the program as the crate of such an error, whichever crate holds the call.
const findForeignCallCrateName = (params: {
  toolProject: ToolProject;
  line: ToolErrorLine;
  functionName: string;
}): PackageName =>
{
  const userName = FOREIGN_USER_PATTERN.exec(params.line.rendered)?.[1];
  const declaringName = params.functionName.split('::')[0];

  for (const toolCrateName of [userName, declaringName])
  {
    const crateName = toolCrateName === undefined ? null : findAnsweringCrateName(params.toolProject, toolCrateName);

    if (crateName !== null)
    {
      return crateName;
    }
  }

  return params.toolProject.rootCrate.name;
};

type ProveLineEffect = ToolLineEffect<ProveFindings, ProveEnd>;

const takeGoalLine = (toolProject: ToolProject, findings: ProveFindings, line: GoalLine): ProveLineEffect =>
{
  const crateName = readCrateName(toolProject, line.crate);

  if (!crateName.success)
  {
    return { kind: 'unreadable', cause: crateName.error };
  }

  const place = findSourcePlace(crateName.value, line);

  if (place === null)
  {
    return { kind: 'unreadable', cause: `it places a goal of the crate ${line.crate} at ${line.file}` };
  }

  const goal: UnprovedGoal = {
    place: place,
    functionName: toReportedName(line.declaration),
    message: cutGoalMessage(`${line.name} : ${line.message}`),
  };

  return {
    kind: 'found',
    findings: {
      ...findings,
      goalLineCount: findings.goalLineCount + 1,
      crates: saveCrateFindings(findings.crates, crateName.value, (crateFindings) =>
      {
        return {
          ...crateFindings,
          goals: crateFindings.goalCount < CHECK_GOAL_MAX_COUNT ? [...crateFindings.goals, goal] : crateFindings.goals,
          goalCount: crateFindings.goalCount + 1,
        };
      }),
    },
  };
};

const saveSourceError = (findings: CrateFindings, error: SourceError): CrateFindings =>
{
  if (error.message.startsWith(COMPILER_FAULT_PREFIX))
  {
    return { ...findings, compilerFault: findings.compilerFault ?? cutMessage(error.message) };
  }

  if (error.message.startsWith(INCLUDE_REFUSED_PREFIX))
  {
    return { ...findings, lacksIncludedFile: true };
  }

  return {
    ...findings,
    rejection: findings.rejection ?? { message: cutMessage(error.message), place: error.place },
  };
};

const takeErrorLine = (toolProject: ToolProject, findings: ProveFindings, line: ToolErrorLine): ProveLineEffect =>
{
  const counted: ProveFindings = { ...findings, errorLineCount: findings.errorLineCount + 1 };

  if (line.severity === 'warning')
  {
    return { kind: 'found', findings: counted };
  }

  const foreignFunctionName = findForeignFunctionName(line.message);

  if (foreignFunctionName !== null)
  {
    const crateName = findForeignCallCrateName({
      toolProject: toolProject,
      line: line,
      functionName: foreignFunctionName,
    });
    const crates = saveCrateFindings(findings.crates, crateName, (crateFindings) =>
    {
      return {
        ...crateFindings,
        foreignFunctionNames: [...crateFindings.foreignFunctionNames, foreignFunctionName],
      };
    });

    return { kind: 'found', findings: { ...counted, crates: crates } };
  }

  const error = readSourceError(toolProject, line);

  if (!error.success)
  {
    return { kind: 'unreadable', cause: error.error };
  }

  const crates = saveCrateFindings(findings.crates, error.value.crateName, (crateFindings) =>
  {
    return saveSourceError(crateFindings, error.value);
  });

  return { kind: 'found', findings: { ...counted, crates: crates } };
};

export const lacksIncludedFile = (report: ProveReport): boolean =>
{
  return report.findings.crates.values().some((findings) => findings.lacksIncludedFile);
};

export const buildProveReportReader = (toolProject: ToolProject): ToolReportReader<ProveFindings, ProveEnd> =>
{
  return buildReportReader({
    schema: proveLineSchema,
    noFindings: { crates: new Map(), goalLineCount: 0, errorLineCount: 0 },
    readLine: (findings, line): ProveLineEffect =>
    {
      switch (line.reason)
      {
        case 'goal':
          return takeGoalLine(toolProject, findings, line);
        case 'error':
          return takeErrorLine(toolProject, findings, line);
        case 'prove-finished':
          return {
            kind: 'ended',
            end: {
              verdict: line.verdict,
              exitStatus: line.exit_status,
              message: line.message,
              goalLineCount: line.goals,
              errorLineCount: line.errors,
              assumedFunctionNames: line.assumed,
              mayLackAssumed: line.assumed_may_lack,
              aloneCrateNames: line.alone,
            },
          };
      }
    },
  });
};
