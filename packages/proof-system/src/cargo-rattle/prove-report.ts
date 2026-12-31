import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { GoalDetails, ProofPaste } from '../proof-system.ts';
import type {
  ToolErrorLine,
  ToolLineEffect,
  ToolReport,
  ToolReportReader,
  ToolReportRun,
  ToolSourceError,
} from './diagnostic-lines.ts';
import type { ToolProject, UnsupportedSettingName } from './tool-project.ts';

import { packagePathSchema } from '@rattlebell/contract/manifest';
import { cutGoalMessage, cutMessage } from '@rattlebell/contract/reported-text';
import { z } from 'zod';

import {
  buildReportReader,
  isProofRejection,
  readPackageName,
  readSourceError,
  removeQuotedText,
  toolErrorLineSchema,
  toolPlaceShape,
} from './diagnostic-lines.ts';
import { findAnsweringPackageName, findPackagePath, findSourcePlace } from './tool-project.ts';

const toPastePurpose = (toolPurpose: string): ProofPaste['purpose'] =>
{
  switch (toolPurpose)
  {
    case 'answer':
    case 'invariants':
      return toolPurpose;
    case 'default_tactic':
      return 'default-tactic';
    default:
      return 'other';
  }
};

const brokenBySchema = z.object({
  values: z.array(z.object({ name: z.string(), value: z.string() })).min(1),
  caveat: z.string().nullable(),
});

const factSchema = z.object({
  name: z.string(),
  text: z.string(),
  // Whether the author has to write it, so the text is its type.
  given: z.boolean(),
});

const pasteSchema = z.object({
  purpose: z.string().transform(toPastePurpose),
  // Relative to the folder of the crate. With a slash at its end it is a folder, for any module in it.
  file: packagePathSchema,
  text: z.string(),
});

const goalLineSchema = z.object({
  reason: z.literal('goal'),
  crate: z.string(),
  declaration: z.string(),
  name: z.string(),
  message: z.string(),
  // How its proof ended. A text, since a newer tool can know more of them.
  status: z.string().nullable().default(null),
  file: z.string(),
  ...toolPlaceShape,
  // Each of these is a hint alone, so one in an unknown form is left out and costs no answer.
  broken_by: brokenBySchema.nullable().optional().catch(undefined),
  facts: z.array(factSchema).optional().catch(undefined),
  notes: z.array(z.string()).optional().catch(undefined),
  paste: z.array(pasteSchema).optional().catch(undefined),
});

type GoalLine = z.output<typeof goalLineSchema>;

// Of a goal the search for a proof gave up on at a limit, which says nothing about the code.
const TIMED_OUT_GOAL_STATUS = 'timed_out';

const proveFinishedLineSchema = z.object({
  reason: z.literal('prove-finished'),
  // A text, since a newer tool can know more verdicts.
  verdict: z.string(),
  exit_status: z.number().int(),
  // How many lines name a goal, and how many an error or a warning.
  goals: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  // How many errors a step found, where it found more than the tool lists.
  errors_found: z.number().int().nonnegative().nullable().default(null),
  errors_listed: z.number().int().nonnegative().nullable().default(null),
  message: z.string().nullable(),
  // The functions the proof takes on trust.
  assumed: z.array(z.string()).default([]),
  // Whether the program may have foreign functions the tool did not see.
  assumed_may_lack: z.boolean().default(false),
  // The libraries it proved as a part of no program.
  alone: z.array(z.string()).default([]),
});

export type ProveEnd = z.output<typeof proveFinishedLineSchema>;

// Written by take-crates.py for each crate that the proof took from built files.
const crateTakenLineSchema = z.object({
  reason: z.literal('crate-taken'),
  crate: z.string(),
});

const proveLineSchema = z.discriminatedUnion('reason', [
  goalLineSchema,
  toolErrorLineSchema,
  crateTakenLineSchema,
  proveFinishedLineSchema,
]);

export type CrateFindingGoal = {
  kind: 'goal';
  message: string;
  place: SourcePlace;
  // The function it is of, as the proofs name it.
  declaration: string;
  isTimedOut: boolean;
  details: GoalDetails;
};

type CrateFindingError = {
  message: string;
  // null for an error of the whole crate.
  place: SourcePlace | null;
};

// An error that no other kind holds.
type CrateFindingRejection = CrateFindingError & {
  kind: 'rejection';
};

// A file the code includes and the proof cannot read. A proof sees the sources alone, so the file may still be there.
type CrateFindingUnreadInclude = CrateFindingError & {
  kind: 'unread-include';
};

// Valid code the proof does not take.
type CrateFindingUnsupportedSetting = CrateFindingError & {
  kind: 'unsupported-setting';
  settingName: UnsupportedSettingName;
};

// A call of a function of another language.
type CrateFindingForeignCall = CrateFindingError & {
  kind: 'foreign-call';
  foreignFunctionName: string;
};

// An error that rests on a bug or a limit of the compiler, or on a fault of the machine.
type CrateFindingUndecided = CrateFindingError & {
  kind: 'undecided';
};

// One thing the tool holds against a crate.
export type CrateFinding =
  | CrateFindingGoal
  | CrateFindingRejection
  | CrateFindingUnreadInclude
  | CrateFindingUnsupportedSetting
  | CrateFindingForeignCall
  | CrateFindingUndecided;

// What the tool holds against the crates of one package.
export type PackageFindings = {
  // In the order the tool names them. Of the goals, the first ones.
  entries: CrateFinding[];
  goalCount: number;
};

export type ProveFindings = {
  // Without the packages the tool holds nothing against.
  findingsByPackage: Map<PackageName, PackageFindings>;
  // With the warnings, as the tool counts.
  errorLineCount: number;
  takenCrateNames: string[];
};

export type ProveReport = ToolReport<ProveFindings, ProveEnd>;

export type ProveReportRun = ToolReportRun<ProveFindings, ProveEnd>;

// Of one package, so an output of any length takes a bounded memory. The errors need no bound, since the tool lists at
// most a hundred of a step.
export const KEPT_GOAL_MAX_COUNT = 10_000;

const addPackageFinding = (findings: PackageFindings, finding: CrateFinding): PackageFindings =>
{
  if (finding.kind !== 'goal')
  {
    return { ...findings, entries: [...findings.entries, finding] };
  }

  return {
    entries: findings.goalCount < KEPT_GOAL_MAX_COUNT ? [...findings.entries, finding] : findings.entries,
    goalCount: findings.goalCount + 1,
  };
};

const emptyPackageFindings: PackageFindings = { entries: [], goalCount: 0 };

type LocatedFinding = {
  packageName: PackageName;
  finding: CrateFinding;
};

const addToItsPackage = (
  findingsByPackage: ProveFindings['findingsByPackage'],
  located: LocatedFinding,
): ProveFindings['findingsByPackage'] =>
{
  const findings = findingsByPackage.get(located.packageName) ?? emptyPackageFindings;

  return new Map(findingsByPackage).set(located.packageName, addPackageFinding(findings, located.finding));
};

export const listFindingsOfKind = <TKind extends CrateFinding['kind']>(
  findings: PackageFindings,
  kind: TKind,
): Extract<CrateFinding, { kind: TKind; }>[] =>
{
  return findings.entries.filter((finding): finding is Extract<CrateFinding, { kind: TKind; }> =>
  {
    return finding.kind === kind;
  });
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

// The package that answers for the call. The tool names the program as the crate of such an error, whichever crate holds
// the call.
const findForeignCallPackageName = (params: {
  toolProject: ToolProject;
  line: ToolErrorLine;
  functionName: string;
}): PackageName =>
{
  const userName = foreignUserPattern.exec(params.line.rendered)?.[1];
  const declaringName = params.functionName.split('::')[0];

  for (const toolCrateName of [userName, declaringName])
  {
    const packageName = toolCrateName === undefined
      ? null
      : findAnsweringPackageName(params.toolProject, toolCrateName);

    if (packageName !== null)
    {
      return packageName;
    }
  }

  return params.toolProject.rootPackage.name;
};

// How the compiler refuses two crates that each set an allocator. The conformance spec holds it against a real release.
const allocatorClashPattern = /^`([^`]+)` and `([^`]+)` both define `global::extern-[^`]+`$/u;

// The package of the library whose allocator clashes with that of the generated program. Null for a clash between crates
// of the project, which no program can link.
const findAllocatorPackageName = (toolProject: ToolProject, message: string): PackageName | null =>
{
  const clashingNames = allocatorClashPattern.exec(message)?.slice(1) ?? [];
  const clashingCrates = toolProject.crates.filter((crate) => clashingNames.includes(crate.name));

  return clashingCrates.some((crate) => crate.kind === 'generated-program')
    ? clashingCrates.find((crate) => crate.kind === 'library')?.package.name ?? null
    : null;
};

type ProveLineEffect = ToolLineEffect<ProveFindings, ProveEnd>;

// null for a text of the generated program, which stands in no package, so it is not for the author to paste.
const findPasteDestination = (params: {
  toolProject: ToolProject;
  packageName: PackageName;
  toolCrateName: string;
  // Relative to the folder of the crate, with a slash at the end of a folder.
  pastePath: string;
}): ProofPaste['destination'] | null =>
{
  const isFolder = params.pastePath.endsWith('/');
  const cratePath = isFolder ? params.pastePath.slice(0, -1) : params.pastePath;
  const path = findPackagePath(params.toolProject, params.packageName, `${params.toolCrateName}/${cratePath}`);

  return path === null ? null : { kind: isFolder ? 'folder' : 'file', path: path };
};

const readGoalDetails = (params: {
  toolProject: ToolProject;
  packageName: PackageName;
  line: GoalLine;
}): GoalDetails =>
{
  const details: GoalDetails = {};

  if (params.line.broken_by !== undefined)
  {
    details.brokenBy = params.line.broken_by;
  }

  if (params.line.facts !== undefined)
  {
    details.facts = params.line.facts
      .filter((fact) => !fact.given)
      .map((fact) => ({ name: fact.name, text: fact.text }));
    details.givens = params.line.facts
      .filter((fact) => fact.given)
      .map((fact) => ({ name: fact.name, type: fact.text }));
  }

  if (params.line.notes !== undefined)
  {
    details.notes = params.line.notes;
  }

  if (params.line.paste !== undefined)
  {
    details.pastes = params.line.paste.flatMap((toolPaste) =>
    {
      const destination = findPasteDestination({
        toolProject: params.toolProject,
        packageName: params.packageName,
        toolCrateName: params.line.crate,
        pastePath: toolPaste.file,
      });

      return destination === null
        ? []
        : [{ purpose: toolPaste.purpose, destination: destination, text: toolPaste.text }];
    });
  }

  return details;
};

const takeGoalLine = (params: {
  toolProject: ToolProject;
  findings: ProveFindings;
  line: GoalLine;
}): ProveLineEffect =>
{
  const packageName = readPackageName(params.toolProject, params.line.crate);

  if (!packageName.success)
  {
    return { kind: 'unreadable', cause: packageName.error };
  }

  const place = findSourcePlace({
    toolProject: params.toolProject,
    packageName: packageName.value,
    toolPlace: params.line,
  });

  if (place === null)
  {
    return {
      kind: 'unreadable',
      cause: `it places a goal of the crate ${params.line.crate} at ${params.line.file}`,
    };
  }

  const goal: CrateFindingGoal = {
    kind: 'goal',
    message: cutGoalMessage(`${params.line.name} : ${params.line.message}`),
    place: place,
    declaration: params.line.declaration,
    isTimedOut: params.line.status === TIMED_OUT_GOAL_STATUS,
    details: readGoalDetails({ toolProject: params.toolProject, packageName: packageName.value, line: params.line }),
  };

  return {
    kind: 'found',
    findings: {
      ...params.findings,
      findingsByPackage: addToItsPackage(params.findings.findingsByPackage, {
        packageName: packageName.value,
        finding: goal,
      }),
    },
  };
};

const classifySourceError = (sourceError: ToolSourceError): CrateFinding =>
{
  const { message, place } = sourceError.error;
  const error: CrateFindingError = { message: cutMessage(message), place: place };

  if (!isProofRejection(sourceError))
  {
    return { kind: 'undecided', ...error };
  }

  if (message.startsWith(INCLUDE_REFUSED_PREFIX))
  {
    return { kind: 'unread-include', ...error };
  }

  if (saysUnsupportedCode(message))
  {
    return { kind: 'unsupported-setting', ...error, settingName: 'language-feature' };
  }

  return { kind: 'rejection', ...error };
};

// An error whose package its text says rather than its fields.
const readErrorOfPackage = (params: {
  toolProject: ToolProject;
  packageName: PackageName;
  line: ToolErrorLine;
}): CrateFindingError =>
{
  return {
    message: cutMessage(params.line.message),
    place: findSourcePlace({
      toolProject: params.toolProject,
      packageName: params.packageName,
      toolPlace: params.line,
    }),
  };
};

const readErrorFinding = (toolProject: ToolProject, line: ToolErrorLine): Result<LocatedFinding, string> =>
{
  const foreignFunctionName = findForeignFunctionName(line.message);

  if (foreignFunctionName !== null)
  {
    const packageName = findForeignCallPackageName({
      toolProject: toolProject,
      line: line,
      functionName: foreignFunctionName,
    });
    const error = readErrorOfPackage({ toolProject: toolProject, packageName: packageName, line: line });

    return {
      success: true,
      value: {
        packageName: packageName,
        finding: { kind: 'foreign-call', ...error, foreignFunctionName: foreignFunctionName },
      },
    };
  }

  const allocatorPackageName = findAllocatorPackageName(toolProject, line.message);

  if (allocatorPackageName !== null)
  {
    const error = readErrorOfPackage({ toolProject: toolProject, packageName: allocatorPackageName, line: line });

    return {
      success: true,
      value: {
        packageName: allocatorPackageName,
        finding: { kind: 'unsupported-setting', ...error, settingName: 'global-allocator' },
      },
    };
  }

  const sourceError = readSourceError(toolProject, line);

  if (!sourceError.success)
  {
    return sourceError;
  }

  return {
    success: true,
    value: { packageName: sourceError.value.error.crateName, finding: classifySourceError(sourceError.value) },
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

  const located = readErrorFinding(params.toolProject, params.line);

  if (!located.success)
  {
    return { kind: 'unreadable', cause: located.error };
  }

  const findingsByPackage = addToItsPackage(counted.findingsByPackage, located.value);

  return { kind: 'found', findings: { ...counted, findingsByPackage: findingsByPackage } };
};

export const lacksIncludedFile = (report: ProveReport): boolean =>
{
  return report.findings.findingsByPackage.values().some((findings) =>
  {
    return listFindingsOfKind(findings, 'unread-include').length > 0;
  });
};

export const buildProveReportReader = (toolProject: ToolProject): ToolReportReader<ProveFindings, ProveEnd> =>
{
  return buildReportReader({
    schema: proveLineSchema,
    noFindings: { findingsByPackage: new Map(), errorLineCount: 0, takenCrateNames: [] },
    readLine: (findings, line): ProveLineEffect =>
    {
      switch (line.reason)
      {
        case 'goal':
          return takeGoalLine({ toolProject: toolProject, findings: findings, line: line });
        case 'error':
          return takeErrorLine({ toolProject: toolProject, findings: findings, line: line });
        case 'crate-taken':
          return {
            kind: 'found',
            findings: { ...findings, takenCrateNames: [...findings.takenCrateNames, line.crate] },
          };
        case 'prove-finished':
          return { kind: 'ended', end: line };
      }
    },
  });
};
