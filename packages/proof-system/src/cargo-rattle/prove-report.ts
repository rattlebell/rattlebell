import type { SourcePlace, UnprovedGoal } from '@rattlebell/contract/checks';
import type { PackageName } from '@rattlebell/contract/names';

import type {
  ToolErrorLine,
  ToolLineEffect,
  ToolReport,
  ToolReportReader,
  ToolReportRun,
  ToolSourceError,
} from './diagnostic-lines.ts';
import type { ToolProject } from './tool-project.ts';

import { CHECK_GOAL_MAX_COUNT } from '@rattlebell/contract/limits';
import { cutGoalMessage, cutMessage, toReportedName } from '@rattlebell/contract/reported-text';
import { z } from 'zod';

import {
  buildReportReader,
  isProofRejection,
  readCrateName,
  readSourceError,
  removeQuotedText,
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

type GoalLine = z.output<typeof goalLineSchema>;

const proveFinishedLineSchema = z.object({
  reason: z.literal('prove-finished'),
  // A text, since a newer tool can know more verdicts.
  verdict: z.string(),
  exit_status: z.number().int(),
  // How many lines name a goal, and how many an error or a warning.
  goals: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  message: z.string().nullable(),
  // The functions the proof takes on trust.
  assumed: z.array(z.string()).default([]),
  // Whether the program may have foreign functions the tool did not see.
  assumed_may_lack: z.boolean().default(false),
  // The libraries it proved as a part of no program.
  alone: z.array(z.string()).default([]),
});

export type ProveEnd = z.output<typeof proveFinishedLineSchema>;

const proveLineSchema = z.discriminatedUnion('reason', [goalLineSchema, toolErrorLineSchema, proveFinishedLineSchema]);

// The name in an answer for valid code the proofs of the compiler do not support yet.
const LANGUAGE_FEATURE_SETTING_NAME = 'language-feature';

// The name in an answer for an allocator of a library, since the tool proves a library fully only below a program, and
// each program sets an allocator too.
const GLOBAL_ALLOCATOR_SETTING_NAME = 'global-allocator';

// What the tool holds against one crate.
export type CrateFindings = {
  // The first error that no field below holds.
  rejection: { message: string; place: SourcePlace | null; } | null;
  // Whether it cannot read a file the code includes. A proof sees the sources alone, so the file may still be there.
  lacksIncludedFile: boolean;
  // What of its valid code the proof does not take, each name once.
  unsupportedSettings: string[];
  // The first error that leaves the crate undecided, since it rests on a bug or a limit of the compiler, or on a fault of
  // the machine.
  undecidedCause: string | null;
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

export type ProveReport = ToolReport<ProveFindings, ProveEnd>;

export type ProveReportRun = ToolReportRun<ProveFindings, ProveEnd>;

export const emptyCrateFindings: CrateFindings = {
  rejection: null,
  lacksIncludedFile: false,
  unsupportedSettings: [],
  undecidedCause: null,
  goals: [],
  goalCount: 0,
  foreignFunctionNames: [],
};

const buildChangedCrates = (params: {
  crates: ProveFindings['crates'];
  crateName: PackageName;
  change: (findings: CrateFindings) => CrateFindings;
}): ProveFindings['crates'] =>
{
  const findings = params.crates.get(params.crateName) ?? emptyCrateFindings;

  return new Map(params.crates).set(params.crateName, params.change(findings));
};

// The two texts by which the compiler refuses a proof for a function of another language. The conformance spec holds
// them against a real release.
const foreignCallPatterns = [
  /^the program needs `([^`]+)`, which is foreign or which its crate's theorem leaves out$/u,
  /^a proved function uses `([^`]+)`, which is foreign and unsafe$/u,
];

// The line of the compiler that names the crate whose function calls the foreign one.
const foreignUserPattern = /^ {4}`([^`]+)` uses it/mu;

// How the compiler refuses an include_str! or an include_bytes! whose file it cannot read. The conformance spec holds it
// against a real release.
const INCLUDE_REFUSED_PREFIX = '`include_str!` needs a UTF-8 file, and `include_bytes!` any file';

// How the compiler says that its proofs do not support valid code yet, without what it quotes. A text that asks the
// author for a proof by hand, `no proof can be generated yet for …`, is a rejection.
const unsupportedCodePatterns = [
  /\bproofs (?:don't support|don't yet support|can't yet) /u,
  / can't be proved yet, since /u,
  /\bproved code can't use `` here yet; /u,
  /\bthe compiler can't yet check this item's statement against its source/u,
  /\ba (?:generic type|model with) .*can't yet /u,
  /\ba ghost field can't yet /u,
  /\ba type with further levels can't state `` yet/u,
  /\ba clause can't name an `` const parameter yet/u,
  /\ba trait's method with no body can't have a clause yet if /u,
  /\ba `` can't name the other clauses yet on /u,
  /\ba function of `` is too large for the check of its MIR's types/u,
];

const saysUnsupportedCode = (message: string): boolean =>
{
  const unquotedText = removeQuotedText(message);

  return unsupportedCodePatterns.some((pattern) => pattern.test(unquotedText));
};

const findForeignFunctionName = (message: string): string | null =>
{
  for (const pattern of foreignCallPatterns)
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
  const userName = foreignUserPattern.exec(params.line.rendered)?.[1];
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

// How the compiler refuses two crates that each set an allocator. The conformance spec holds it against a real release.
const allocatorClashPattern = /^`([^`]+)` and `([^`]+)` both define `global::extern-[^`]+`$/u;

// The library whose allocator clashes with that of the generated program. Null for a clash between crates of the
// project, which no program can link.
const findAllocatorCrateName = (toolProject: ToolProject, message: string): PackageName | null =>
{
  const clashingNames = allocatorClashPattern.exec(message)?.slice(1) ?? [];

  if (!clashingNames.some((name) => name === toolProject.generatedProgramName))
  {
    return null;
  }

  return toolProject.crates.find((crate) => clashingNames.includes(crate.name))?.name ?? null;
};

type ProveLineEffect = ToolLineEffect<ProveFindings, ProveEnd>;

const takeGoalLine = (params: {
  toolProject: ToolProject;
  findings: ProveFindings;
  line: GoalLine;
}): ProveLineEffect =>
{
  const crateName = readCrateName(params.toolProject, params.line.crate);

  if (!crateName.success)
  {
    return { kind: 'unreadable', cause: crateName.error };
  }

  const place = findSourcePlace(crateName.value, params.line);

  if (place === null)
  {
    return {
      kind: 'unreadable',
      cause: `it places a goal of the crate ${params.line.crate} at ${params.line.file}`,
    };
  }

  const goal: UnprovedGoal = {
    place: place,
    functionName: toReportedName(params.line.declaration),
    message: cutGoalMessage(`${params.line.name} : ${params.line.message}`),
  };
  const crates = buildChangedCrates({
    crates: params.findings.crates,
    crateName: crateName.value,
    change: (findings) =>
    {
      return {
        ...findings,
        goals: findings.goalCount < CHECK_GOAL_MAX_COUNT ? [...findings.goals, goal] : findings.goals,
        goalCount: findings.goalCount + 1,
      };
    },
  });

  return {
    kind: 'found',
    findings: { ...params.findings, goalLineCount: params.findings.goalLineCount + 1, crates: crates },
  };
};

const addUnsupportedSetting = (findings: CrateFindings, settingName: string): CrateFindings =>
{
  return { ...findings, unsupportedSettings: [...new Set([...findings.unsupportedSettings, settingName])] };
};

const addSourceError = (findings: CrateFindings, sourceError: ToolSourceError): CrateFindings =>
{
  const error = sourceError.error;

  if (!isProofRejection(sourceError))
  {
    return { ...findings, undecidedCause: findings.undecidedCause ?? cutMessage(error.message) };
  }

  if (error.message.startsWith(INCLUDE_REFUSED_PREFIX))
  {
    return { ...findings, lacksIncludedFile: true };
  }

  if (saysUnsupportedCode(error.message))
  {
    return addUnsupportedSetting(findings, LANGUAGE_FEATURE_SETTING_NAME);
  }

  return {
    ...findings,
    rejection: findings.rejection ?? { message: cutMessage(error.message), place: error.place },
  };
};

const takeErrorLine = (params: {
  toolProject: ToolProject;
  findings: ProveFindings;
  line: ToolErrorLine;
}): ProveLineEffect =>
{
  const counted: ProveFindings = { ...params.findings, errorLineCount: params.findings.errorLineCount + 1 };

  if (params.line.severity === 'warning')
  {
    return { kind: 'found', findings: counted };
  }

  const foreignFunctionName = findForeignFunctionName(params.line.message);

  if (foreignFunctionName !== null)
  {
    const crates = buildChangedCrates({
      crates: counted.crates,
      crateName: findForeignCallCrateName({
        toolProject: params.toolProject,
        line: params.line,
        functionName: foreignFunctionName,
      }),
      change: (findings) =>
      {
        return { ...findings, foreignFunctionNames: [...findings.foreignFunctionNames, foreignFunctionName] };
      },
    });

    return { kind: 'found', findings: { ...counted, crates: crates } };
  }

  const allocatorCrateName = findAllocatorCrateName(params.toolProject, params.line.message);

  if (allocatorCrateName !== null)
  {
    const crates = buildChangedCrates({
      crates: counted.crates,
      crateName: allocatorCrateName,
      change: (findings) => addUnsupportedSetting(findings, GLOBAL_ALLOCATOR_SETTING_NAME),
    });

    return { kind: 'found', findings: { ...counted, crates: crates } };
  }

  const sourceError = readSourceError(params.toolProject, params.line);

  if (!sourceError.success)
  {
    return { kind: 'unreadable', cause: sourceError.error };
  }

  const crates = buildChangedCrates({
    crates: counted.crates,
    crateName: sourceError.value.error.crateName,
    change: (findings) => addSourceError(findings, sourceError.value),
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
          return takeGoalLine({ toolProject: toolProject, findings: findings, line: line });
        case 'error':
          return takeErrorLine({ toolProject: toolProject, findings: findings, line: line });
        case 'prove-finished':
          return { kind: 'ended', end: line };
      }
    },
  });
};
