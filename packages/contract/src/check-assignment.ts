import { z } from 'zod';

import type { Result } from './errors.ts';

import { artifactEntryKeySchema } from './artifact-entry.ts';
import { buildBoundedRecordSchema } from './bounded-collections.ts';
import { runningCheckRunSchema } from './checks.ts';
import { formatInvalidFields } from './errors.ts';
import { parseJsonText } from './json-text.ts';
import { ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT, ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT } from './limits.ts';
import { findOwnEntry, packageNameSchema } from './names.ts';
import { sizedIntegritySchema } from './versions.ts';

// What whoever starts a task hands to it alone. Every assignment shares the artifact entries the task may take and the
// parse, and the one of a check adds the run. No route answers an assignment, since the addresses in it open files nobody
// else may load. Whoever holds the address of an assignment holds all of it.

// A change an older checker would misread takes the next number. A new field does not, since the parse drops it.
export const CHECK_ASSIGNMENT_FORMAT_VERSION = 1;

export const signedUrlSchema = z.url({ protocol: /^https$/u });

const handedEntrySchema = z.object({
  key: artifactEntryKeySchema,
  // parseArtifactEntry reads it, once its bytes are those of the integrity.
  document: sizedIntegritySchema.extend({ url: signedUrlSchema }),
  // Of the packed artifacts, each by buildArtifactFileName. A writer hands a check those of requiredArtifactKinds, and a
  // task passes over a name it does not ask for.
  artifactUrls: buildBoundedRecordSchema(
    ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT,
    z.record(z.string(), signedUrlSchema),
  ),
});

export type HandedEntry = z.infer<typeof handedEntrySchema>;

// By the package each entry is of. A package without an entry is absent, so the record can be empty.
export const handedEntriesSchema = buildBoundedRecordSchema(
  ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
  z.record(packageNameSchema, handedEntrySchema),
);

const checkAssignmentSchema = z.object({
  formatVersion: z.literal(CHECK_ASSIGNMENT_FORMAT_VERSION),
  run: runningCheckRunSchema,
  // Of the packages below the version, whose versions the run names. A check proves one without an entry itself.
  entries: handedEntriesSchema,
});

export type CheckAssignment = z.infer<typeof checkAssignmentSchema>;

// The side of a pipe that declares the fields: the front of a transform, which declares none itself, and the back of any
// other pipe, whose front only bounds the count.
const getFieldsSchema = (schema: z.core.$ZodType): z.core.$ZodType =>
{
  if (!(schema instanceof z.ZodPipe))
  {
    return schema;
  }

  return getFieldsSchema(schema.out instanceof z.ZodTransform ? schema.in : schema.out);
};

// Keeps the name of each field the schema declares. Every other segment becomes *, since the key of a record names a
// package or a file, and so does one that stands where this walk knows no schema.
const hideRecordKeys = (schema: z.core.$ZodType | null, path: PropertyKey[]): PropertyKey[] =>
{
  const [segment, ...segmentsBelow] = path;

  if (segment === undefined)
  {
    return [];
  }

  const fieldsSchema = schema === null ? null : getFieldsSchema(schema);
  const fieldSchemas: Record<string, z.core.$ZodType> = fieldsSchema instanceof z.ZodObject ? fieldsSchema.shape : {};
  const fieldSchema = findOwnEntry(fieldSchemas, String(segment));

  if (fieldSchema !== null)
  {
    return [segment, ...hideRecordKeys(fieldSchema, segmentsBelow)];
  }

  const valueSchema = fieldsSchema instanceof z.ZodRecord ? fieldsSchema.valueType : null;

  return ['*', ...hideRecordKeys(valueSchema, segmentsBelow)];
};

// The assignment of a task by its schema. Its failure names the first faulty field, and neither a value nor the key of a
// record, since the answer and the log of the task carry it.
export const parseAssignment = <TAssignment>(
  schema: z.ZodType<TAssignment>,
  text: string,
): Result<TAssignment, string> =>
{
  const assignment = schema.safeParse(parseJsonText(text));

  if (assignment.success)
  {
    return { success: true, value: assignment.data };
  }

  const firstIssues = assignment.error.issues.slice(0, 1).map((issue) =>
  {
    return {
      ...issue,
      path: hideRecordKeys(schema, issue.path),
      // The message of zod repeats each unknown key.
      message: issue.code === 'unrecognized_keys' ? 'holds a key it does not know' : issue.message,
    };
  });

  return { success: false, error: formatInvalidFields(firstIssues) };
};

export const parseCheckAssignment = (text: string): Result<CheckAssignment, string> =>
{
  return parseAssignment(checkAssignmentSchema, text);
};
