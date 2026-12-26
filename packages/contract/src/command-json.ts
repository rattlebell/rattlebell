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
import { versionSchema } from './versions.ts';

// The one JSON object a command of bell writes to stdout under --json: its result, or the error it ended with.
const buildCommandJsonDocumentSchema = <TResult extends z.ZodType>(resultSchema: TResult) =>
{
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), result: resultSchema }),
    z.object({ ok: z.literal(false), error: bellErrorSchema }),
  ]);
};

export type CommandJsonDocument = z.infer<ReturnType<typeof buildCommandJsonDocumentSchema<z.ZodUnknown>>>;

// The --json document of any command, read for whether it succeeded and, if not, the error it ended with; the result of
// a success stays unread.
export const commandJsonDocumentSchema = buildCommandJsonDocumentSchema(z.unknown());

const checkPackageIdentitySchema = z.object({ name: packageNameSchema, version: versionSchema });

// The refusals of the platform, and one the platform checker answers as undecided, since the registry does not know it.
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
/** @deprecated It has no successor yet: bell adds one over checkAnswerSchema with its new check command. */
export const checkCommandResultSchema = z.object({
  packages: z.array(z.discriminatedUnion('state', [
    checkPackageIdentitySchema.extend({ state: z.literal('accepted') }),
    checkPackageIdentitySchema.extend({
      state: z.literal('refused'),
      refusal: checkCommandRefusalSchema,
      // Every goal of the failed step, the one of the refusal first; only beside a refusal of the kind goal-failed.
      goals: z.array(failedGoalSchema).min(1).max(CHECK_GOAL_MAX_COUNT).optional(),
    }),
    checkPackageIdentitySchema.extend({ state: z.literal('undecided'), cause: z.unknown() }),
  ])),
  // The target the check ran for, as text, because a reader older than the CLI knows no target added since; it and the
  // provenance are absent from the result of a CLI older than both.
  target: z.string().optional(),
  provenance: platformCheckProvenanceSchema.optional(),
  // Unread, because a reader older than the CLI knows no error code added since and must not refuse the result for it.
  hostFault: z.unknown().optional(),
});

/** @deprecated It has no successor yet, as checkCommandResultSchema. */
export type CheckCommandResult = z.infer<typeof checkCommandResultSchema>;

/** @deprecated It has no successor yet, as checkCommandResultSchema. */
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

/** @deprecated It has no successor yet, as checkCommandResultSchema. */
export const checkCommandJsonDocumentSchema = buildCommandJsonDocumentSchema(checkCommandResultSchema);

/** @deprecated It has no successor yet, as checkCommandResultSchema. */
export type CheckCommandJsonDocument = z.infer<typeof checkCommandJsonDocumentSchema>;
