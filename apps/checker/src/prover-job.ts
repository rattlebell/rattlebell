import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';

import type { CheckerCommandRun } from './checker/user.ts';

import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';
import { artifactEntryInputsSchema } from '@rattlebell/contract/artifact-entry';
import { buildBoundedListSchema } from '@rattlebell/contract/bounded-collections';
import {
  assumedFunctionsSchema,
  checkAnswerSchema,
  checkedProgramSchema,
  checkProvenanceSchema,
} from '@rattlebell/contract/checks';
import { compilerIdentitySchema } from '@rattlebell/contract/compilers';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT, PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { crateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { buildNoVerdictAnswer, buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { hasUniqueNames } from '@rattlebell/contract/unique-texts';
import { integritySchema, sizedIntegritySchema, versionSchema } from '@rattlebell/contract/versions';
import { z } from 'zod';

// What the runner, which is root, hands to the prover process, which runs as the checker user.
export const proverJobSchema = z.object({
  rootName: packageNameSchema,
  // The version under check and every version below it, each with its tarball, which the prover process unpacks.
  packages: z.array(z.object({
    name: packageNameSchema,
    version: versionSchema,
    integrity: integritySchema,
    tarballFilePath: z.string(),
  })),
  // An InstalledProofToolchain, which the prover process hands to the proof system as it stands.
  toolchain: z.object({
    compiler: compilerIdentitySchema,
    integrities: checkProvenanceSchema.pick({
      compilerIntegrity: true,
      buildIntegrity: true,
      proofKitIntegrity: true,
    }),
    folderPath: z.string(),
  }),
  // The BuiltCrates the proof takes. Each folder and its files belong to root and stand below no folder the checker user
  // can write to, so that user reads them and can change none.
  builtCrates: z.array(z.object({
    name: crateNameSchema,
    version: versionSchema,
    folderPath: z.string(),
    files: z.record(z.string(), sizedIntegritySchema),
    assumed: assumedFunctionsSchema,
  })),
  // An empty folder that belongs to the checker user.
  workFolderPath: z.string(),
  proofDeadlineMs: z.number(),
  // The timeout of the check, which an answer timed-out names, since the proof had only what the steps before it left
  // of that.
  timeoutSeconds: z.number(),
});

export type ProverJob = z.infer<typeof proverJobSchema>;

// The work folder of the proof system, which holds everything the tool is handed and all it builds.
export const buildProofFolderPath = (job: Pick<ProverJob, 'workFolderPath'>): string =>
{
  return `${job.workFolderPath}/proof`;
};

// Where the prover process leaves the file of a proved program. The runner builds the path itself and takes none from
// the prover process.
export const buildProvedProgramPath = (job: Pick<ProverJob, 'workFolderPath'>, programName: ProgramName): string =>
{
  return `${job.workFolderPath}/programs/${programName}`;
};

const proverReportSchema = z.object({
  answer: checkAnswerSchema,
  // The proved programs of an accepted version, with the integrity the proof says of each.
  programs: buildBoundedListSchema(
    PACKAGE_PROGRAM_MAX_COUNT,
    z.array(checkedProgramSchema.pick({ name: true, integrity: true })),
  ).refine(hasUniqueNames, 'two programs have one name'),
  // Whether a file of a built crate unpacked to something else than the job says, which the message of the answer names.
  isBuiltCrateMismatch: z.boolean(),
}).refine(
  (report) => report.programs.length === 0 || report.answer.state === 'accepted',
  'programs stand beside an answer that is not accepted',
).refine(
  ({ answer, isBuiltCrateMismatch }) =>
  {
    return !isBuiltCrateMismatch || (answer.state === 'undecided' && answer.cause.kind === 'no-verdict');
  },
  'a mismatch stands beside an answer that has a verdict or ran out of time',
);

export type ProverReport = z.infer<typeof proverReportSchema>;

// The report of a check that ends without a proof.
export const buildAnswerReport = (answer: CheckAnswer): ProverReport =>
{
  return { answer: answer, programs: [], isBuiltCrateMismatch: false };
};

export const buildNoVerdictReport = (reason: string): ProverReport =>
{
  return buildAnswerReport(buildNoVerdictAnswer(reason));
};

const BUILT_CRATES_DISCARDED_REASON =
  'the proof took files of earlier proofs and did not end accepted, so the check has to be made without them';

// What a check may say of a proof that was handed built crates. One of them can be the cause of every answer but
// accepted, and what the proof says of it can quote their files, so that answer never leaves the log.
export const decideBuiltCratesReport = (report: ProverReport): ProverReport =>
{
  return report.answer.state === 'accepted' ? report : buildNoVerdictReport(BUILT_CRATES_DISCARDED_REASON);
};

const listedPackageSchema = z.object({
  name: packageNameSchema,
  crates: artifactEntryInputsSchema.shape.crates,
});

const crateListSchema = z.object({
  // As many as the inputs of an entry name, the version under check among them. parseCrateList reads each.
  packages: z.array(z.unknown()).max(ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT + 1),
});

// The crates of every package of a check, the version under check last.
export type CrateList = {
  packages: z.infer<typeof listedPackageSchema>[];
};

// What stands of a command that ran as the checker user, after every process of that user was told to end.
export type ConfinedRun = CheckerCommandRun & {
  processesEnd: ChildProcessOutcome;
};

export type ConfinedRunFault = {
  // After processes-live-on, the runner starts nothing more as the checker user and takes nothing from it.
  kind: 'processes-live-on' | 'timed-out' | 'failed';
  reason: string;
};

// The one line a command printed, which a package it read may have written. A failed end of the processes wins over
// every other fault, since a process that lives on could change what the runner takes.
const readConfinedLine = (processText: string, run: ConfinedRun): Result<string, ConfinedRunFault> =>
{
  const commandFault = hasSucceeded(run.end) ? null : `${processText} ${formatChildProcessOutcome(run.end)}`;

  if (!hasSucceeded(run.processesEnd))
  {
    const processesFault = `the end of the processes of the checker user ${
      formatChildProcessOutcome(run.processesEnd)
    }`;

    return {
      success: false,
      error: {
        kind: 'processes-live-on',
        reason: commandFault === null || run.end.kind === 'timed-out'
          ? processesFault
          : `${commandFault}, and ${processesFault}`,
      },
    };
  }

  if (commandFault !== null)
  {
    return {
      success: false,
      error: { kind: run.end.kind === 'timed-out' ? 'timed-out' : 'failed', reason: commandFault },
    };
  }

  if (run.stdoutLines === null)
  {
    return { success: false, error: { kind: 'failed', reason: `${processText} printed more than the runner reads` } };
  }

  const [line] = run.stdoutLines;

  return line === undefined || run.stdoutLines.length !== 1
    ? {
      success: false,
      error: { kind: 'failed', reason: `${processText} printed ${run.stdoutLines.length} lines, not one` },
    }
    : { success: true, value: line };
};

export const decideProverReport = (run: ConfinedRun, timeoutSeconds: number): ProverReport =>
{
  const line = readConfinedLine('the prover process', run);

  if (!line.success)
  {
    return line.error.kind === 'timed-out'
      ? buildAnswerReport(buildTimedOutAnswer(timeoutSeconds))
      : buildNoVerdictReport(line.error.reason);
  }

  const report = proverReportSchema.safeParse(parseJsonText(line.value));

  return report.success ? report.data : buildNoVerdictReport('the prover process printed no answer');
};

export const readCrateListLine = (run: ConfinedRun): Result<string, ConfinedRunFault> =>
{
  return readConfinedLine('the process of the crate list', run);
};

// Apart from the read of the line, which alone decides whether the prover process may start.
export const parseCrateList = (line: string): Result<CrateList, string> =>
{
  const noCrateList = { success: false as const, error: 'the process of the crate list printed no crate list' };
  const crateList = crateListSchema.safeParse(parseJsonText(line));

  if (!crateList.success)
  {
    return noCrateList;
  }

  const packages: CrateList['packages'] = [];

  // One after the other up to the first fault, since zod keeps an issue for each, and a line of nothing but faults takes
  // it gigabytes.
  for (const entry of crateList.data.packages)
  {
    const listedPackage = listedPackageSchema.safeParse(entry);

    if (!listedPackage.success)
    {
      return noCrateList;
    }

    packages.push(listedPackage.data);
  }

  return { success: true, value: { packages: packages } };
};
