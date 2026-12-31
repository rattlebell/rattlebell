import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { CheckAnswer } from '@rattlebell/contract/checks';
import type { ProgramName } from '@rattlebell/contract/names';

import { formatChildProcessOutcome, hasSucceeded } from '@rattlebell/child-process/child-process';
import {
  checkAnswerSchema,
  checkedProgramSchema,
  checkProvenanceSchema,
  hasUniqueNames,
} from '@rattlebell/contract/checks';
import { compilerIdentitySchema } from '@rattlebell/contract/compilers';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { crateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { buildNoVerdictAnswer, buildTimedOutAnswer } from '@rattlebell/contract/reported-text';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';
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
    fileIntegrities: z.record(z.string(), integritySchema),
  })),
  // An empty folder that belongs to the checker user.
  workFolderPath: z.string(),
  proofDeadlineMs: z.number(),
  // The timeout of the check, which an answer timed-out names, since the proof had only what the steps before it left
  // of that.
  timeoutSeconds: z.number(),
});

export type ProverJob = z.infer<typeof proverJobSchema>;

// Where the prover process leaves the file of a proved program. The runner builds the path itself and takes none from
// the prover process.
export const buildProvedProgramPath = (job: Pick<ProverJob, 'workFolderPath'>, programName: ProgramName): string =>
{
  return `${job.workFolderPath}/programs/${programName}`;
};

const TAKEN_CRATE_MAX_COUNT = 4096;

// The count comes before the entries, since zod keeps an issue for each faulty one, and a line of a package can hold
// millions.
const buildReportedListSchema = <TEntry extends z.ZodType<{ name: string; }>>(params: {
  entrySchema: TEntry;
  maxCount: number;
  duplicateText: string;
}) =>
{
  return z.array(z.unknown())
    .max(params.maxCount)
    .pipe(z.array(params.entrySchema))
    .refine(hasUniqueNames, params.duplicateText);
};

const proverReportSchema = z.object({
  answer: checkAnswerSchema,
  // The proved programs of an accepted version, with the integrity the proof says of each.
  programs: buildReportedListSchema({
    entrySchema: checkedProgramSchema.pick({ name: true, integrity: true }),
    maxCount: PACKAGE_PROGRAM_MAX_COUNT,
    duplicateText: 'two programs have one name',
  }),
  // The crates of the dependencies the proof took from built files.
  takenCrates: buildReportedListSchema({
    entrySchema: z.object({ name: crateNameSchema, version: versionSchema }),
    maxCount: TAKEN_CRATE_MAX_COUNT,
    duplicateText: 'two taken crates have one name',
  }),
}).refine(
  (report) => report.programs.length === 0 || report.answer.state === 'accepted',
  'programs stand beside an answer that is not accepted',
);

export type ProverReport = z.infer<typeof proverReportSchema>;

// The report of a check that ends without a proof.
export const buildAnswerReport = (answer: CheckAnswer): ProverReport =>
{
  return { answer: answer, programs: [], takenCrates: [] };
};

export const buildNoVerdictReport = (reason: string): ProverReport =>
{
  return buildAnswerReport(buildNoVerdictAnswer(reason));
};

// The one line the prover process prints. A package it read may have written it, so what is no such line is no verdict.
export const parseProverReport = (stdoutLines: string[] | null): ProverReport =>
{
  if (stdoutLines === null)
  {
    return buildNoVerdictReport('the prover process printed more than the runner reads');
  }

  const [line] = stdoutLines;

  if (line === undefined || stdoutLines.length !== 1)
  {
    return buildNoVerdictReport(`the prover process printed ${stdoutLines.length} lines, not one`);
  }

  const report = proverReportSchema.safeParse(parseJsonText(line));

  return report.success ? report.data : buildNoVerdictReport('the prover process printed no answer');
};

// A failed end of the processes wins over a timeout, since a process that lives on could change what the runner takes.
export const decideProverReport = (params: {
  proverEnd: ChildProcessOutcome;
  stdoutLines: string[] | null;
  processesEnd: ChildProcessOutcome;
  timeoutSeconds: number;
}): ProverReport =>
{
  const isTimedOut = params.proverEnd.kind === 'timed-out';
  const faults: string[] = [];

  if (!isTimedOut && !hasSucceeded(params.proverEnd))
  {
    faults.push(`the prover process ${formatChildProcessOutcome(params.proverEnd)}`);
  }

  if (!hasSucceeded(params.processesEnd))
  {
    faults.push(`the end of the processes of the checker user ${formatChildProcessOutcome(params.processesEnd)}`);
  }

  if (faults.length > 0)
  {
    return buildNoVerdictReport(faults.join(', and '));
  }

  return isTimedOut
    ? buildAnswerReport(buildTimedOutAnswer(params.timeoutSeconds))
    : parseProverReport(params.stdoutLines);
};
