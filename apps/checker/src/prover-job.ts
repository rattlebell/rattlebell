import type { CheckAnswer } from '@rattlebell/contract/checks';

import { checkAnswerSchema, checkProvenanceSchema } from '@rattlebell/contract/checks';
import { compilerIdentitySchema } from '@rattlebell/contract/compilers';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildNoVerdictAnswer } from '@rattlebell/contract/reported-text';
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
  // An empty folder that belongs to the checker user.
  workFolderPath: z.string(),
  proofDeadlineMs: z.number(),
  // The timeout of the check, which an answer timed-out names, since the proof had only what the steps before it left
  // of that.
  timeoutSeconds: z.number(),
});

export type ProverJob = z.infer<typeof proverJobSchema>;

// The one line the prover process prints. A package it read may have written it, so what is no such line is no verdict.
export const parseProverAnswer = (stdoutLines: string[] | null): CheckAnswer =>
{
  if (stdoutLines === null)
  {
    return buildNoVerdictAnswer('the prover process printed more than the runner reads');
  }

  const [line] = stdoutLines;

  if (line === undefined || stdoutLines.length !== 1)
  {
    return buildNoVerdictAnswer(`the prover process printed ${stdoutLines.length} lines, not one`);
  }

  const answer = checkAnswerSchema.safeParse(parseJsonText(line));

  return answer.success ? answer.data : buildNoVerdictAnswer('the prover process printed no answer');
};
