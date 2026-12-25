import { z } from 'zod';

// A released bell reads documents of a newer registry, so a value of a kind it does not know must not refuse the whole
// document. The marker holds the fields that name the kind: a value it refuses is unknown, and a known one is parsed in
// full, so a malformed value still fails.

export const buildKnownValueSchema = <TValue extends z.ZodType>(params: {
  value: TValue;
  marker: z.ZodType;
}): z.ZodType<z.output<TValue> | null, z.input<TValue>> =>
{
  return z.preprocess(
    (value: z.input<TValue>) => params.marker.safeParse(value).success ? value : null,
    params.value.nullable(),
  );
};

type KindOption = z.ZodObject<{ kind: z.ZodLiteral<string>; }>;

// A union on kind that reads a value of a kind none of its options names as null.
export const buildKnownKindSchema = <TOptions extends [KindOption, ...KindOption[]]>(
  union: z.ZodDiscriminatedUnion<TOptions, 'kind'>,
): z.ZodType<z.output<TOptions[number]> | null, z.input<TOptions[number]>> =>
{
  return buildKnownValueSchema({
    value: union,
    marker: z.object({ kind: z.enum(union.options.map((option) => option.shape.kind.value)) }),
  });
};

export const buildKnownListSchema = <TEntry extends z.ZodType>(params: {
  entry: TEntry;
  marker: z.ZodType;
}): z.ZodType<z.output<TEntry>[], z.input<TEntry>[]> =>
{
  return z.array(buildKnownValueSchema({ value: params.entry, marker: params.marker }))
    .transform((entries) => entries.filter((entry) => entry !== null));
};
