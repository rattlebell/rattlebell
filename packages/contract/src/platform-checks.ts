import { z } from 'zod';

import {
  checkerImageSchema,
  dependencyCombinationSchema,
  reportedNameRefusedCharacters,
  sourcePlaceSchema,
} from './checks.ts';
import { buildKnownKindSchema, buildKnownListSchema } from './known-values.ts';
import {
  PLATFORM_CHECK_ASSUMPTION_MAX_COUNT,
  PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH,
  PLATFORM_CHECK_GOAL_MAX_LENGTH,
} from './limits.ts';
import { packageNameSchema } from './names.ts';
import { toolchainIdentitySchema } from './toolchains.ts';
import { integritySchema, versionSchema } from './versions.ts';

// The checks by the commit of the Anthropic compiler, as bell up to 0.8.0 reads them. checks.ts and package-document.ts
// replace this module: it goes whole once no caller imports it.

export {
  buildPlatformCheckResultKey,
  dependencyCombinationSchema,
  platformCheckCallerIdSchema,
  platformCheckResultFolderSchema,
  sourcePlaceSchema,
} from './checks.ts';
export type { DependencyCombination, PlatformCheckCallerId, PlatformCheckResultFolder, SourcePlace } from './checks.ts';

/** @deprecated Replaced by reportedNameRefusedCharacters of checks.ts. */
export const assumptionNameRefusedCharacters = reportedNameRefusedCharacters;

// The platform checks each published version itself, by a verified build with a toolchain; it reads apart from the
// proof a publisher declares, which nobody verifies. A version has at most one check per toolchain: a retry after a
// timeout and a run with newer versions below are the same check.

// What accepted means. Rule 1: each target of the package built. Rule 2: a program that links the library gets its
// verdict too, and no assumption stands open. It rises only when that meaning changes.
/** @deprecated Replaced by the methodVersion of proofSystemIdentitySchema in checks.ts. */
export const CHECK_RULE = 2;

const checkRuleSchema = z.number().int().positive();

// pending is "not checked yet": queued, running, or no check at all. Closed, as the step of a refusal below: a new fact
// adds a field, never a value, since a released bell refuses a value it does not know.
/** @deprecated Replaced by checkStates of checks.ts. */
export const platformCheckStates = ['pending', 'accepted', 'refused', 'undecided'] as const;

/** @deprecated Replaced by checkStateSchema and versionCheckStateSchema of checks.ts. */
export const platformCheckStateSchema = z.enum(platformCheckStates);

/** @deprecated Replaced by CheckState and VersionCheckState of checks.ts. */
export type PlatformCheckState = z.infer<typeof platformCheckStateSchema>;

// The steps of a verified build: contracts, theorem, and typing per crate, and a verdict per program.
/** @deprecated It ends without a successor: a proof system names no step. */
export const platformCheckStepSchema = z.enum(['contracts', 'theorem', 'typing', 'verdict']);

/** @deprecated It ends without a successor: a proof system names no step. */
export type PlatformCheckStep = z.infer<typeof platformCheckStepSchema>;

// What a proof rests on and nothing proves: an item of an extern "Rattle" block no crate defines, a function of another
// language, or a module that says it is unproved.
/** @deprecated Replaced by the assumed function names of an accepted CheckAnswer in checks.ts. */
export const openAssumptionSchema = z.object({
  kind: z.enum(['extern-item', 'foreign', 'unproved-module']),
  // The path as Rattle names it, such as file_path::open.
  name: z.string()
    .min(1)
    .max(PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH)
    .refine((name) => name.search(reportedNameRefusedCharacters) === -1, 'holds a character an assumption refuses'),
});

/** @deprecated Replaced by the assumed function names of an accepted CheckAnswer in checks.ts. */
export type OpenAssumption = z.infer<typeof openAssumptionSchema>;

/** @deprecated Replaced by unprovedGoalSchema of checks.ts. */
export const failedGoalSchema = z.object({
  // The goal Rattle names as failed, as it prints it.
  goal: z.string().min(1).max(PLATFORM_CHECK_GOAL_MAX_LENGTH),
  place: sourcePlaceSchema,
});

/** @deprecated Replaced by UnprovedGoal of checks.ts. */
export type FailedGoal = z.infer<typeof failedGoalSchema>;

// A reader of a run takes a kind it does not know as a refusal without a detail, so a new kind may join, at the end.
/** @deprecated Replaced by the cause of a refused checkAnswerSchema in checks.ts. */
export const platformCheckRefusalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('goal-failed'),
    step: platformCheckStepSchema,
    ...failedGoalSchema.shape,
  }),
  // A package below whose own target the same build refused. An assumption open below refuses the crate above only where
  // the verdict of that crate names it.
  z.object({
    kind: z.literal('dependency-refused'),
    name: packageNameSchema,
    version: versionSchema,
  }),
  z.object({
    kind: z.literal('assumption-open'),
    assumptions: z.array(openAssumptionSchema).min(1).max(PLATFORM_CHECK_ASSUMPTION_MAX_COUNT),
  }),
]);

/** @deprecated Replaced by the cause of a refused CheckAnswer in checks.ts. */
export type PlatformCheckRefusal = z.infer<typeof platformCheckRefusalSchema>;

// The toolchain of a check. One from before checks named their target ran on x86-64 Linux.
/** @deprecated Replaced by compilerIdentitySchema of compilers.ts, whose target is never missing. */
export const checkedToolchainSchema = toolchainIdentitySchema.extend({
  target: toolchainIdentitySchema.shape.target.default('x86_64-linux'),
});

/** @deprecated Replaced by checkIdentitySchema of checks.ts. */
export const platformCheckIdentitySchema = checkedToolchainSchema.extend({
  name: packageNameSchema,
  version: versionSchema,
});

/** @deprecated Replaced by CheckIdentity of checks.ts. */
export type PlatformCheckIdentity = z.infer<typeof platformCheckIdentitySchema>;

// What an answer was made with beside its toolchain.
/** @deprecated Replaced by checkProvenanceSchema of checks.ts. */
export const platformCheckProvenanceSchema = z.object({
  checkRule: checkRuleSchema,
  // The archives the toolchain and its proof kit were installed from; null where bell holds no record of one.
  toolchainIntegrity: integritySchema.nullable(),
  proofKitIntegrity: integritySchema.nullable(),
  bellVersion: versionSchema,
});

/** @deprecated Replaced by CheckProvenance of checks.ts. */
export type PlatformCheckProvenance = z.infer<typeof platformCheckProvenanceSchema>;

/** @deprecated Replaced by ToolchainIntegrities of listed-toolchains.ts. */
export type ArchiveIntegrities = Pick<PlatformCheckProvenance, 'toolchainIntegrity' | 'proofKitIntegrity'>;

const platformCheckRunSchema = platformCheckIdentitySchema.extend({
  // The versions whose contracts the build used, fixed when the check starts.
  dependencies: dependencyCombinationSchema,
  queuedAt: z.iso.datetime(),
});

const platformCheckFinishedRunSchema = platformCheckRunSchema.extend({
  finishedAt: z.iso.datetime(),
  // Absent on a run from before checks recorded it.
  provenance: platformCheckProvenanceSchema.optional(),
  checkerImage: checkerImageSchema.optional(),
});

const pendingPlatformCheckSchema = platformCheckRunSchema.extend({
  state: z.literal('pending'),
  // null while the check is queued: its dependencies name a build only once it started.
  startedAt: z.iso.datetime().nullable().default(null),
});

const finishedPlatformCheckSchema = z.discriminatedUnion('state', [
  platformCheckFinishedRunSchema.extend({ state: z.literal('accepted') }),
  platformCheckFinishedRunSchema.extend({
    state: z.literal('refused'),
    // null where the refusal is missing or of a kind this reader does not know.
    refusal: buildKnownKindSchema(platformCheckRefusalSchema),
  }),
  // The build outlasted the timeout twice; timeoutSeconds is the timeout of its last attempt.
  platformCheckFinishedRunSchema.extend({
    state: z.literal('undecided'),
    timeoutSeconds: z.number().int().positive(),
  }),
]);

// The latest run of one check, which the route getPlatformCheck answers. A check runs again once a newer version below
// is accepted, so the run can read pending or refused while the index document says accepted.
/** @deprecated Replaced by checkRunSchema of checks.ts. */
export const platformCheckSchema = z.discriminatedUnion('state', [
  pendingPlatformCheckSchema,
  finishedPlatformCheckSchema,
]);

/** @deprecated Replaced by CheckRun of checks.ts. */
export type PlatformCheck = z.infer<typeof platformCheckSchema>;

// An entry of finished is the first check of one published version, so a version stands there at most once.
const firstPlatformCheckSchema = z.object({
  // The run that finished first over all toolchains of the version. No later run replaces it, so a wave of renewals
  // moves no entry. For a version checked before the registry kept first runs, it is the oldest run the registry knew
  // when it began to keep them.
  firstRun: finishedPlatformCheckSchema,
  // What getVersionPlatformCheckState gives now for the states the index document lists of the version. It can differ
  // from the state of firstRun, such as accepted after a renewal of a refused one.
  versionPlatformCheckState: platformCheckStateSchema,
});

// A check that runs now, a renewal included.
const runningPlatformCheckSchema = pendingPlatformCheckSchema.extend({ startedAt: z.iso.datetime() });

/** @deprecated Replaced by latestChecksSchema of checks.ts. */
export const latestPlatformChecksSchema = z.object({
  // The latest finishedAt of firstRun first. An unpublished version is absent; a yanked one stays.
  finished: buildKnownListSchema({
    entry: firstPlatformCheckSchema,
    marker: z.object({ firstRun: checkedToolchainSchema }),
  }),
  // The latest startedAt first, one entry per version and toolchain. A version can stand in finished too.
  running: buildKnownListSchema({ entry: runningPlatformCheckSchema, marker: checkedToolchainSchema }),
});

/** @deprecated Replaced by LatestChecks of checks.ts. */
export type LatestPlatformChecks = z.infer<typeof latestPlatformChecksSchema>;

// The answer of the platform checker to one check, which it writes once to the results bucket and the registry reads.
// Undecided carries no cause: the log of the run names it. Closed, since the registry stores what stands here: it learns
// a new field before a checker writes one.
const platformCheckResultIdentitySchema = platformCheckIdentitySchema.extend({
  formatVersion: z.literal(1),
  provenance: platformCheckProvenanceSchema.strict().optional(),
}).strict();

/** @deprecated Replaced by checkResultDocumentSchema of checks.ts. */
export const platformCheckResultDocumentSchema = z.discriminatedUnion('state', [
  platformCheckResultIdentitySchema.extend({ state: z.literal('accepted') }),
  platformCheckResultIdentitySchema.extend({ state: z.literal('refused'), refusal: platformCheckRefusalSchema }),
  platformCheckResultIdentitySchema.extend({ state: z.literal('undecided') }),
]);

/** @deprecated Replaced by CheckResultDocument of checks.ts. */
export type PlatformCheckResultDocument = z.infer<typeof platformCheckResultDocumentSchema>;

const indexPlatformCheckEntrySchema = checkedToolchainSchema.extend({
  // An answer from before checks named their rule came from rule 1. It never decides which answer counts.
  checkRule: checkRuleSchema.default(1),
});

// A check as the index document lists it beside its version; the detail stays on its route.
/** @deprecated Replaced by packageCheckSchema of checks.ts. */
export const indexPlatformCheckSchema = z.discriminatedUnion('state', [
  indexPlatformCheckEntrySchema.extend({
    state: z.literal('accepted'),
    // The version counts as accepted with each of these, listed in no order; the registry alone knows why one counts.
    // [{}] says accepted without a dependency. A registry that lists no combinations yet leaves the field out.
    acceptedCombinations: z.array(dependencyCombinationSchema).optional(),
  }),
  indexPlatformCheckEntrySchema.extend({ state: platformCheckStateSchema.exclude(['accepted']) }),
]);

/** @deprecated Replaced by PackageCheck of checks.ts. */
export type IndexPlatformCheck = z.infer<typeof indexPlatformCheckSchema>;

// Takes the newest check first, as the index document lists them. pending and undecided are no answer, so an older
// answer stands behind them.
/** @deprecated Replaced by findCountingCheck of package-document.ts. */
export const findNewestPlatformCheckAnswer = <TCheck extends { state: PlatformCheckState; }>(
  platformChecks: TCheck[],
): TCheck | null =>
{
  return platformChecks.find((check) => check.state === 'accepted' || check.state === 'refused') ?? null;
};

// The state of a version for a reader without a toolchain of its own, by the newest answer. It takes the states the
// index document lists, one per toolchain, the newest first, and never the latest run getPlatformCheck answers. A
// project with a toolchain asks getVersionPlatformState of index-document.ts.
/** @deprecated Replaced by getVersionCheckState of package-document.ts. */
export const getVersionPlatformCheckState = (platformChecks: { state: PlatformCheckState; }[]): PlatformCheckState =>
{
  const newestAnswer = findNewestPlatformCheckAnswer(platformChecks);

  if (newestAnswer !== null)
  {
    return newestAnswer.state;
  }

  if (platformChecks.length === 0 || platformChecks.some((check) => check.state === 'pending'))
  {
    return 'pending';
  }

  return 'undecided';
};
