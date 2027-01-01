import { z } from 'zod';

import type { Result } from './errors.ts';

import { artifactEntryKeySchema } from './artifact-entry.ts';
import { buildBoundedRecordSchema } from './bounded-collections.ts';
import { assumedFunctionsSchema, runningCheckRunSchema } from './checks.ts';
import { formatInvalidFields } from './errors.ts';
import { parseJsonText } from './json-text.ts';
import { ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT, ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT } from './limits.ts';
import { packageNameSchema } from './names.ts';
import { sizedIntegritySchema } from './versions.ts';

// What whoever starts a check hands to its task alone: the run, and the artifact entries the task may take. No route
// answers one, since the addresses in it open files nobody else may load. Whoever holds the address of an assignment
// holds all of it.

// A change an older checker would misread takes the next number. A new field does not, since the parse drops it.
export const CHECK_ASSIGNMENT_FORMAT_VERSION = 1;

export const signedUrlSchema = z.url({ protocol: /^https$/u });

const handedEntrySchema = z.object({
  key: artifactEntryKeySchema,
  // parseArtifactEntry reads it, once its bytes are those of the integrity.
  document: sizedIntegritySchema.extend({ url: signedUrlSchema }),
  // Of the packed artifacts, each by buildArtifactFileName. A checker passes over a name it does not ask for.
  artifactUrls: buildBoundedRecordSchema(
    ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT,
    z.record(z.string(), signedUrlSchema),
  ),
  // Of the accepted answer of the very run that saved the entry.
  assumed: assumedFunctionsSchema,
});

export type HandedEntry = z.infer<typeof handedEntrySchema>;

const checkAssignmentSchema = z.object({
  formatVersion: z.literal(CHECK_ASSIGNMENT_FORMAT_VERSION),
  run: runningCheckRunSchema,
  // By the package below the version, whose version the run names. A package without an entry is absent, and a check proves
  // it itself, so an empty record is an assignment too.
  entries: buildBoundedRecordSchema(
    ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
    z.record(packageNameSchema, handedEntrySchema),
  ),
});

export type CheckAssignment = z.infer<typeof checkAssignmentSchema>;

// Each holds a record, whose keys name packages and files.
const recordFieldNames: PropertyKey[] = ['dependencies', 'entries', 'artifactUrls'];

const hideRecordKeys = (path: PropertyKey[]): PropertyKey[] =>
{
  return path.map((segment, i) =>
  {
    const parent = path[i - 1];

    return parent !== undefined && recordFieldNames.includes(parent) ? '*' : segment;
  });
};

// Its failure names the first faulty field, and neither a value nor the key of a record, since the answer and the log of
// the check carry it.
export const parseCheckAssignment = (text: string): Result<CheckAssignment, string> =>
{
  const assignment = checkAssignmentSchema.safeParse(parseJsonText(text));

  if (assignment.success)
  {
    return { success: true, value: assignment.data };
  }

  const firstIssues = assignment.error.issues.slice(0, 1).map((issue) =>
  {
    return { ...issue, path: hideRecordKeys(issue.path) };
  });

  return { success: false, error: formatInvalidFields(firstIssues) };
};
