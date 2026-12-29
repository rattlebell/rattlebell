import { z } from 'zod';

type VersionReadingSchema<TFields extends z.ZodRawShape> = z.ZodDiscriminatedUnion<[
  z.ZodObject<{ state: z.ZodLiteral<'available'>; } & TFields>,
  z.ZodObject<{ state: z.ZodLiteral<'pending'>; }>,
  z.ZodObject<{ state: z.ZodLiteral<'none'>; }>,
], 'state'>;

// What the registry answers for one version of something it reads out of the sources after the publish. The fields stand
// beside the state, so a schema of them alone reads an available answer too. Closed: a released client refuses the whole
// answer for a state it does not know, so a new reason for a missing one adds a field, never a state.
export const buildVersionReadingSchema = <TFields extends z.ZodRawShape>(
  fields: TFields,
): VersionReadingSchema<TFields> =>
{
  return z.discriminatedUnion('state', [
    z.object({ state: z.literal('available'), ...fields }),
    // The registry has none yet, and one is on its way.
    z.object({ state: z.literal('pending') }),
    // None is on its way. Only a later check of the version can bring one.
    z.object({ state: z.literal('none') }),
  ]);
};
