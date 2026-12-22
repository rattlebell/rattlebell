import { z } from 'zod';

import { archivePathSchema } from './archive-paths.ts';
import { PLATFORM_CHECK_GOAL_MAX_LENGTH } from './limits.ts';
import { packageNameSchema } from './names.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { versionSchema } from './versions.ts';

// The platform checks each published version itself, by a verified build with a toolchain; it reads apart from the
// proof a publisher declares, which nobody verifies. A version has at most one check per toolchain, keyed by its name,
// its version, and the rattle; a retry after a timeout and a run with newer versions below are the same check.

// pending is "not checked yet": queued, running, or no check at all. Closed, as kind and step below: a new fact adds a
// field, never a value, since a released bell refuses a value it does not know.
export const platformCheckStates = ['pending', 'accepted', 'refused', 'undecided'] as const;

export const platformCheckStateSchema = z.enum(platformCheckStates);

export type PlatformCheckState = z.infer<typeof platformCheckStateSchema>;

// The steps of a verified build: contracts, theorem, and typing per crate, and a verdict per program.
export const platformCheckStepSchema = z.enum(['contracts', 'theorem', 'typing', 'verdict']);

export type PlatformCheckStep = z.infer<typeof platformCheckStepSchema>;

export const platformCheckRefusalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('goal-failed'),
    step: platformCheckStepSchema,
    // The goal Rattle names as failed, as it prints it.
    goal: z.string().min(1).max(PLATFORM_CHECK_GOAL_MAX_LENGTH),
    place: z.object({
      path: archivePathSchema,
      line: z.number().int().positive(),
      column: z.number().int().positive(),
    }),
  }),
  // A package below whose crate the same build refused: a crate is never accepted while one below it is refused.
  z.object({
    kind: z.literal('dependency-refused'),
    name: packageNameSchema,
    version: versionSchema,
  }),
]);

export type PlatformCheckRefusal = z.infer<typeof platformCheckRefusalSchema>;

// Every package below a version, not only its direct dependencies, each with its exact version.
export const dependencyCombinationSchema = z.record(packageNameSchema, versionSchema);

export type DependencyCombination = z.infer<typeof dependencyCombinationSchema>;

const platformCheckIdentitySchema = z.object({
  name: packageNameSchema,
  version: versionSchema,
  rattle: rattleRevisionSchema,
  // The versions whose contracts the build used, fixed when the check starts.
  dependencies: dependencyCombinationSchema,
  queuedAt: z.iso.datetime(),
});

// The latest run of one check, which the route getPlatformCheck answers. A check runs again once a newer version below
// is accepted, so the run can read pending or refused while the index document says accepted, with the combinations of
// the runs before.
export const platformCheckSchema = z.discriminatedUnion('state', [
  platformCheckIdentitySchema.extend({
    state: z.literal('pending'),
    // null while the check is queued: its dependencies name a build only once it started.
    startedAt: z.iso.datetime().nullable().default(null),
  }),
  platformCheckIdentitySchema.extend({ state: z.literal('accepted'), finishedAt: z.iso.datetime() }),
  platformCheckIdentitySchema.extend({
    state: z.literal('refused'),
    finishedAt: z.iso.datetime(),
    refusal: platformCheckRefusalSchema,
  }),
  // The build outlasted the timeout twice; timeoutSeconds is the timeout of its last attempt.
  platformCheckIdentitySchema.extend({
    state: z.literal('undecided'),
    finishedAt: z.iso.datetime(),
    timeoutSeconds: z.number().int().positive(),
  }),
]);

export type PlatformCheck = z.infer<typeof platformCheckSchema>;

// The answer of the platform checker to one check, which it writes once to the results bucket and the registry reads.
// Undecided carries no cause: the log of the run names it.
const platformCheckResultIdentitySchema = z.strictObject({
  formatVersion: z.literal(1),
  name: packageNameSchema,
  version: versionSchema,
  rattle: rattleRevisionSchema,
});

export const platformCheckResultDocumentSchema = z.discriminatedUnion('state', [
  platformCheckResultIdentitySchema.extend({ state: z.literal('accepted') }),
  platformCheckResultIdentitySchema.extend({ state: z.literal('refused'), refusal: platformCheckRefusalSchema }),
  platformCheckResultIdentitySchema.extend({ state: z.literal('undecided') }),
]);

export type PlatformCheckResultDocument = z.infer<typeof platformCheckResultDocumentSchema>;

// The UserId STS answers for the role session of a checker task, such as `AROA…:<task id>`. It names the folder of the
// result, so the policy of the task role grants the write of that one key through the variable aws:userid.
export const platformCheckCallerIdSchema = z.string()
  .regex(/^[\w+=,.@:-]+$/u)
  .brand<'PlatformCheckCallerId'>();

export type PlatformCheckCallerId = z.infer<typeof platformCheckCallerIdSchema>;

// The folder of the results bucket that the registry gives a checker task, one or more segments with no slash at either
// end.
export const platformCheckResultFolderSchema = z.string()
  .regex(/^[\w.=-]+(?:\/[\w.=-]+)*$/u)
  .brand<'PlatformCheckResultFolder'>();

export type PlatformCheckResultFolder = z.infer<typeof platformCheckResultFolderSchema>;

// The key of the result document of one checker task in the results bucket.
export const buildPlatformCheckResultKey = (params: {
  resultFolder: PlatformCheckResultFolder;
  callerId: PlatformCheckCallerId;
}): string =>
{
  return `${params.resultFolder}/${params.callerId}/result.json`;
};

// A check as the index document lists it beside its version; the detail stays on its route.
export const indexPlatformCheckSchema = z.discriminatedUnion('state', [
  z.object({
    rattle: rattleRevisionSchema,
    state: z.literal('accepted'),
    // The version counts as accepted with each of these, listed in no order; the registry alone knows why one counts.
    // [{}] says accepted without a dependency. A registry that lists no combinations yet leaves the field out.
    acceptedCombinations: z.array(dependencyCombinationSchema).optional(),
  }),
  z.object({
    rattle: rattleRevisionSchema,
    state: platformCheckStateSchema.exclude(['accepted']),
  }),
]);

export type IndexPlatformCheck = z.infer<typeof indexPlatformCheckSchema>;

// The one rule of which check of a version counts, for an install and for every reader that shows the state. It takes
// one entry per toolchain, the newest toolchain first, and reads only the state, so an entry of the index document and a
// check of the registry both answer it. The newest answer counts; pending and undecided are no answer, so an older
// answer stands behind them.
export const getVersionPlatformCheckState = (platformChecks: { state: PlatformCheckState; }[]): PlatformCheckState =>
{
  const newestAnswer = platformChecks.find((check) => check.state === 'accepted' || check.state === 'refused');

  if (newestAnswer !== undefined)
  {
    return newestAnswer.state;
  }

  if (platformChecks.length === 0 || platformChecks.some((check) => check.state === 'pending'))
  {
    return 'pending';
  }

  return 'undecided';
};
