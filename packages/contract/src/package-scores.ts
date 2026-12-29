import { z } from 'zod';

import { versionSchema } from './versions.ts';

// What a client learns of the score of a package: one number, and a level for each part of it. The registry keeps the
// counts and the shares behind a level to itself, so no schema here has a field for one.

export const packageScoreSchema = z.number().int().min(0).max(100);

// In tenths of a point, so 874 is a score of 87.4. The score beside it is its whole part, for a bell that reads no tenths.
export const packageScoreTenthsSchema = z.number().int().min(0).max(1000);

// What a function can prove about itself in its contract. Each list of this file is closed: a client refuses a value it
// does not know. Only a contracts document as the registry serves it leaves out a finding with an unknown claim instead.
export const scoredDimensions = [
  'never-panics',
  'terminates',
  'every-input',
  'no-io',
  // Shown beside the others, and the one that does not count in the score.
  'no-effects',
  'result-described',
  'result-determined',
  'errors-determined',
  'mutation-determined',
] as const;

export const scoredDimensionSchema = z.enum(scoredDimensions);

export type ScoredDimension = z.infer<typeof scoredDimensionSchema>;

// undecided: Rattle proved neither the claim nor its opposite, which leaves the proof of the package as it is.
// almost-perfect ends at 99 of 100, so perfect says that no function is left out.
export const scoreLevels = ['missing', 'undecided', 'weak', 'partial', 'good', 'almost-perfect', 'perfect'] as const;

const scoreLevelSchema = z.enum(scoreLevels);

export type ScoreLevel = z.infer<typeof scoreLevelSchema>;

export const trustBaseLevels = ['nothing-assumed', 'some-assumptions', 'many-assumptions', 'undecided'] as const;

const trustBaseLevelSchema = z.enum(trustBaseLevels);

export type TrustBaseLevel = z.infer<typeof trustBaseLevelSchema>;

export const misleadingContractsLevels = ['none-found', 'a-few', 'many', 'undecided'] as const;

const misleadingContractsLevelSchema = z.enum(misleadingContractsLevels);

export type MisleadingContractsLevel = z.infer<typeof misleadingContractsLevelSchema>;

// The contracts of a version against those of the version before it. not-compared: an older version exists, and nothing
// can be compared with it.
export const stabilityLevels = ['stable', 'slightly-weaker', 'weaker', 'first-version', 'not-compared'] as const;

const stabilityLevelSchema = z.enum(stabilityLevels);

export type StabilityLevel = z.infer<typeof stabilityLevelSchema>;

export const packageScoreReadingSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('scored'),
    // The newest version the platform accepted, which can be older than the latestVersion of the package.
    version: versionSchema,
    score: packageScoreSchema,
    scoreTenths: packageScoreTenthsSchema,
    measuredAt: z.iso.datetime(),
    // Without a dimension that asks of no function of the package, such as errors-determined where none can fail.
    dimensions: z.array(z.object({ dimension: scoredDimensionSchema, level: scoreLevelSchema })),
    contractCoverage: scoreLevelSchema,
    trustBase: trustBaseLevelSchema,
    misleadingContracts: misleadingContractsLevelSchema,
    stability: stabilityLevelSchema,
  }),
  // The version offers no function a contract could describe, so it has no score rather than 0.
  z.object({ state: z.literal('no-public-functions'), version: versionSchema }),
  // The platform accepted no version yet, or has not measured the one it accepted.
  z.object({ state: z.literal('not-scored') }),
]);

export type PackageScoreReading = z.infer<typeof packageScoreReadingSchema>;
