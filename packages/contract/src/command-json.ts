import { z } from 'zod';

import type { PlatformCheckRefusal } from './platform-checks.ts';

import { bellErrorSchema } from './errors.ts';
import { CHECK_GOAL_MAX_COUNT, CHECK_SOURCE_MESSAGE_MAX_LENGTH } from './limits.ts';
import { packageNameSchema } from './names.ts';
import {
  failedGoalSchema,
  platformCheckProvenanceSchema,
  platformCheckRefusalSchema,
  sourcePlaceSchema,
} from './platform-checks.ts';
import { versionIdentitySchema } from './version-identity.ts';

// When the oldest answer of the registry that a run offline took from the store was loaded; absent where it took none.
const commandAsOfSchema = z.iso.datetime().optional();

// Only the command knows the local project. An error from the registry carries no locations in the checkout.
const commandErrorSchema = bellErrorSchema.extend({
  rejectedSources: z.object({
    projectName: packageNameSchema,
    projectFolder: z.string().min(1),
    errors: z.array(z.object({
      crateName: packageNameSchema,
      message: z.string(),
      place: sourcePlaceSchema.nullable(),
    })).min(1),
  }).optional(),
});

export type CommandError = z.infer<typeof commandErrorSchema>;

// The one JSON object a command of bell writes to stdout under --json: its result, or the error it ended with.
export const buildCommandJsonDocumentSchema = <TResult extends z.ZodType>(resultSchema: TResult) =>
{
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), result: resultSchema, asOf: commandAsOfSchema }),
    z.object({ ok: z.literal(false), error: commandErrorSchema, asOf: commandAsOfSchema }),
  ]);
};

export type CommandJsonDocument = z.infer<ReturnType<typeof buildCommandJsonDocumentSchema<z.ZodUnknown>>>;

// The refusals of platformCheckRefusalSchema, and one that `bell check` alone reports.
/** @deprecated Replaced by the cause of a refused checkAnswerSchema in checks.ts. */
export const checkCommandRefusalSchema = z.discriminatedUnion('kind', [
  ...platformCheckRefusalSchema.options,
  // A mistake or a hole in a file of the package, which Rattle rejects again on each run.
  z.object({
    kind: z.literal('source-rejected'),
    message: z.string().max(CHECK_SOURCE_MESSAGE_MAX_LENGTH),
    place: sourcePlaceSchema,
  }),
]);

/** @deprecated Replaced by the cause of a refused CheckAnswer in checks.ts. */
export type CheckCommandRefusal = z.infer<typeof checkCommandRefusalSchema>;

// Whether the refusal is of a kind the platform knows, and not of bell check alone.
/** @deprecated It ends without a successor: the platform knows every cause. */
export const isPlatformCheckRefusal = (refusal: CheckCommandRefusal): refusal is PlatformCheckRefusal =>
{
  return platformCheckRefusalSchema.options.some((option) => option.shape.kind.value === refusal.kind);
};

// The cause of an undecided package and the fault of the machine are for the reader of the output; a program reads only
// the state.
/** @deprecated Use checkCommandResultSchema from proof-command.ts for the current format. */
export const checkCommandResultSchema = z.object({
  packages: z.array(z.discriminatedUnion('state', [
    versionIdentitySchema.extend({ state: z.literal('accepted') }),
    versionIdentitySchema.extend({
      state: z.literal('refused'),
      refusal: checkCommandRefusalSchema,
      // Every goal of the failed step, the one of the refusal first; only beside a refusal of the kind goal-failed.
      goals: z.array(failedGoalSchema).min(1).max(CHECK_GOAL_MAX_COUNT).optional(),
    }),
    versionIdentitySchema.extend({ state: z.literal('undecided'), cause: z.unknown() }),
  ])),
  // The target the check ran for, as text, because a reader older than the CLI knows no target added since; it and the
  // provenance are absent from the result of a CLI older than both.
  target: z.string().optional(),
  provenance: platformCheckProvenanceSchema.optional(),
  // Unread, because a reader older than the CLI knows no error code added since and must not refuse the result for it.
  hostFault: z.unknown().optional(),
});

/** @deprecated Use CheckCommandResult from proof-command.ts for the current format. */
export type CheckCommandResult = z.infer<typeof checkCommandResultSchema>;

/** @deprecated Use CheckCommandResult['packages'][number] from proof-command.ts for the current format. */
export type CheckCommandPackage = CheckCommandResult['packages'][number];

// The refusal at the end of the chain of refused dependencies, the given one where it names no dependency. Null where
// the chain leads to no refused entry or in a circle.
/** @deprecated It ends without a successor: a proof system fills in the causes from below. */
export const findRootRefusal = (
  refusal: CheckCommandRefusal,
  packages: CheckCommandPackage[],
): CheckCommandRefusal | null =>
{
  if (refusal.kind !== 'dependency-refused')
  {
    return refusal;
  }

  const dependency = packages.find((candidate) =>
    candidate.name === refusal.name && candidate.version === refusal.version
  );

  if (dependency?.state !== 'refused')
  {
    return null;
  }

  // Each entry leads on once, so a circle ends at a missing one.
  return findRootRefusal(dependency.refusal, packages.filter((candidate) => candidate !== dependency));
};

/** @deprecated Use checkCommandJsonDocumentSchema from proof-command.ts for the current format. */
export const checkCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(checkCommandResultSchema);

/** @deprecated Use CheckCommandJsonDocument from proof-command.ts for the current format. */
export type CheckCommandJsonDocument = z.infer<typeof checkCommandJsonDocumentSchema>;
