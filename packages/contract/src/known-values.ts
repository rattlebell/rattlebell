import { z } from 'zod';

import { buildBoundedListSchema } from './bounded-collections.ts';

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

// The marker of the kinds the options of a union on kind name.
export const buildKindMarkerSchema = <TOptions extends [KindOption, ...KindOption[]]>(
  union: z.ZodDiscriminatedUnion<TOptions, 'kind'>,
): z.ZodObject<{ kind: z.ZodType<string>; }> =>
{
  return z.object({ kind: z.enum(union.options.map((option) => option.shape.kind.value)) });
};

// A union on kind that reads a value of a kind none of its options names as null.
export const buildKnownKindSchema = <TOptions extends [KindOption, ...KindOption[]]>(
  union: z.ZodDiscriminatedUnion<TOptions, 'kind'>,
): z.ZodType<z.output<TOptions[number]> | null, z.input<TOptions[number]>> =>
{
  return buildKnownValueSchema({ value: union, marker: buildKindMarkerSchema(union) });
};

export const buildKnownListSchema = <TEntry extends z.ZodType>(params: {
  entry: TEntry;
  marker: z.ZodType;
}): z.ZodType<z.output<TEntry>[], z.input<TEntry>[]> =>
{
  return z.array(buildKnownValueSchema({ value: params.entry, marker: params.marker }))
    .transform((entries) => entries.filter((entry) => entry !== null));
};

const VALUE_NAME_MAX_LENGTH = 64;

// What a document can call a value of a closed set, known to this reader or not. Never a path.
const valueNameSchema = z.string().max(VALUE_NAME_MAX_LENGTH).regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u);

// A well-formed name of a value this reader does not know, as a newer writer states it. A malformed one is refused, so it
// never passes for a newer one.
export const buildUnknownNameSchema = (knownNames: readonly string[]): z.ZodType<string> =>
{
  return valueNameSchema.refine((name) => !knownNames.includes(name));
};

// A list on kind of an untrusted document. It drops an entry of a well-formed kind its schema does not know, and refuses
// one whose kind is no name. The count holds the dropped entries too.
export const buildKnownKindListSchema = <TEntry extends z.ZodObject<{ kind: z.ZodType<string, string>; }>>(params: {
  entry: TEntry;
  maxCount: number;
}): z.ZodType<z.output<TEntry>[], unknown[]> =>
{
  const marker = z.object({ kind: params.entry.shape.kind });

  return buildBoundedListSchema(
    params.maxCount,
    z.array(z.looseObject({ kind: valueNameSchema }))
      .pipe(buildKnownListSchema({ entry: params.entry, marker: marker })),
  );
};

type DroppedFields = {
  // Of the object that holds the fields, within the input; empty for the input itself.
  path: PropertyKey[];
  // The object of the input that holds the fields.
  holder: Record<string, unknown>;
  keys: string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
{
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

// The fields of the input the output of its schema lacks, at any depth, an outer object before the ones in it. The schema
// must keep the names of its fields and the order and the count of each array.
export const listDroppedFields = (params: {
  input: unknown;
  output: unknown;
  // Of the input within the document; empty for the document itself.
  path: PropertyKey[];
}): DroppedFields[] =>
{
  const output = params.output;

  if (Array.isArray(params.input) && Array.isArray(output))
  {
    return params.input.flatMap((entry, index) =>
    {
      return listDroppedFields({ input: entry, output: output[index], path: [...params.path, index] });
    });
  }

  if (!isRecord(params.input) || !isRecord(output))
  {
    return [];
  }

  const droppedKeys = Object.keys(params.input).filter((key) => !Object.hasOwn(output, key));
  const nestedFields = Object.entries(params.input)
    .filter(([key]) => Object.hasOwn(output, key))
    .flatMap(([key, value]) =>
    {
      return listDroppedFields({ input: value, output: output[key], path: [...params.path, key] });
    });

  if (droppedKeys.length === 0)
  {
    return nestedFields;
  }

  return [{ path: params.path, holder: params.input, keys: droppedKeys }, ...nestedFields];
};

// Refuses an input with a field, at any depth, that the schema would drop, so a schema shared with an open document is
// closed here without a strict variant of each part. The schema keeps what listDroppedFields asks for.
export const buildClosedSchema = <TSchema extends z.ZodType>(
  schema: TSchema,
): z.ZodType<z.output<TSchema>, z.input<TSchema>> =>
{
  return z.preprocess((input: z.input<TSchema>, context) =>
  {
    const parsed = schema.safeParse(input);

    // The faults of an invalid input are left to the schema itself, which parses it next.
    if (parsed.success)
    {
      for (const fields of listDroppedFields({ input: input, output: parsed.data, path: [] }))
      {
        context.addIssue({ code: 'unrecognized_keys', path: fields.path, keys: fields.keys });
      }
    }

    return input;
  }, schema);
};
