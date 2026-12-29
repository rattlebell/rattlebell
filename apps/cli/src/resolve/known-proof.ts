import type { PackageName } from '@rattlebell/contract/names';
import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

import { z } from 'zod';

import { checkAnswerSchema } from '@rattlebell/contract/checks';
import { packageNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

const crateAnswerSchema = z.object({
  name: packageNameSchema,
  version: versionSchema,
  answer: checkAnswerSchema,
}) satisfies z.ZodType<CrateAnswer>;

// The answers of an earlier proof of a project, as bell keeps them on this machine.
export const knownProofSchema = z.object({
  // The answers say nothing about sources with another one.
  proofInputDigest: integritySchema,
  provedBy: z.enum(['bell check', 'bell prove']),
  packages: z.array(crateAnswerSchema),
});

export type KnownProof = z.infer<typeof knownProofSchema>;

export const listAcceptedNames = (packages: CrateAnswer[]): PackageName[] =>
{
  return packages.filter((crate) => crate.answer.state === 'accepted').map((crate) => crate.name);
};

const hasRefusedAcceptedPackage = (recorded: KnownProof, latest: KnownProof): boolean =>
{
  const acceptedNames = listAcceptedNames(recorded.packages);

  return latest.packages.some((crate) => crate.answer.state === 'refused' && acceptedNames.includes(crate.name));
};

// Which of two proofs stays known. A run over the same sources that ended early, as at its timeout, takes back nothing
// an earlier one proved; one that refuses what the earlier one accepted does.
export const chooseKnownProof = (recorded: KnownProof, latest: KnownProof): KnownProof =>
{
  if (recorded.proofInputDigest !== latest.proofInputDigest || hasRefusedAcceptedPackage(recorded, latest))
  {
    return latest;
  }

  const recordedCount = listAcceptedNames(recorded.packages).length;
  const latestCount = listAcceptedNames(latest.packages).length;

  if (recordedCount !== latestCount)
  {
    return recordedCount > latestCount ? recorded : latest;
  }

  // The verdict of bell check says the more of the two.
  return recorded.provedBy === 'bell check' ? recorded : latest;
};
