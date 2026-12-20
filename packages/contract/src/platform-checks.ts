import { z } from 'zod';

import { archivePathSchema } from './archive-paths.ts';
import { PLATFORM_CHECK_GOAL_MAX_LENGTH } from './limits.ts';
import { packageNameSchema } from './names.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { versionSchema } from './versions.ts';

// The platform checks each published version itself, by a verified build with a toolchain; it reads apart from the
// proof a publisher declares, which nobody verifies. A version has at most one check per toolchain, so its name, its
// version, and the rattle of the toolchain key it; a retry after a timeout is the same check.

// pending is "not checked yet": queued, running, or no check at all. Closed, as kind and step below: a new fact adds a
// field, never a value, since a released bell refuses a value it does not know.
export const platformCheckStates = ['pending', 'accepted', 'refused', 'undecided'] as const;

export const platformCheckStateSchema = z.enum(platformCheckStates);

export type PlatformCheckState = z.infer<typeof platformCheckStateSchema>;

// The states that hold a version back where the platform rule applies.
export type UnacceptedPlatformCheckState = Exclude<PlatformCheckState, 'accepted'>;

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

const platformCheckIdentitySchema = z.object({
  name: packageNameSchema,
  version: versionSchema,
  rattle: rattleRevisionSchema,
  // Every package of the build below the version, with the exact version whose contracts the build used, fixed when
  // the check is queued.
  dependencies: z.record(packageNameSchema, versionSchema),
  queuedAt: z.iso.datetime(),
});

// The detail of one check, which the route getPlatformCheck answers.
export const platformCheckSchema = z.discriminatedUnion('state', [
  platformCheckIdentitySchema.extend({ state: z.literal('pending') }),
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

// A check as the index document lists it beside its version; the detail stays on its route.
export const indexPlatformCheckSchema = z.object({
  rattle: rattleRevisionSchema,
  state: platformCheckStateSchema,
});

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
