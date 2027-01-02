import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { CheckAssignment } from './check-assignment.ts';
import type { Result } from './errors.ts';

import {
  specArtifactEntryInputs,
  specMainCrateName,
  specPackageBelow,
  specUnknownFields,
} from './artifact-entry.fixtures.ts';
import { buildArtifactFileName } from './artifact-entry.ts';
import {
  CHECK_ASSIGNMENT_FORMAT_VERSION,
  handedEntriesSchema,
  parseAssignment,
  parseCheckAssignment,
} from './check-assignment.ts';
import { ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT } from './limits.ts';
import { buildSpecIntegrity } from './listed-toolchains.fixtures.ts';
import { packageNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';

const SIGNATURE = 'signature-of-the-spec';

const buildSignedUrl = (fileName: string): string =>
{
  return `https://files.example.com/${fileName}?signature=${SIGNATURE}`;
};

const stringsName = packageNameSchema.parse('acme__strings');

const specRun = {
  name: specMainCrateName,
  version: specArtifactEntryInputs.version,
  compiler: specArtifactEntryInputs.compiler,
  queuedAt: '2026-12-20T09:00:00.000Z',
  progress: 'running',
  startedAt: '2026-12-20T09:03:00.000Z',
  dependencies: { [stringsName]: specPackageBelow.version, core_text: '2.0.1' },
};

const specDocument = { integrity: buildSpecIntegrity('d'), sizeBytes: 9000, url: buildSignedUrl('entry.json') };
const typingFileName = buildArtifactFileName(stringsName, 'typing');

const specHandedEntry = {
  key: specPackageBelow.key,
  document: specDocument,
  artifactUrls: { [typingFileName]: buildSignedUrl(typingFileName) },
};

const specAssignment = {
  formatVersion: CHECK_ASSIGNMENT_FORMAT_VERSION,
  run: specRun,
  entries: { [stringsName]: specHandedEntry },
};

const parseDocument = (document: unknown): Result<CheckAssignment, string> =>
{
  return parseCheckAssignment(JSON.stringify(document));
};

const buildAssignmentWithEntry = (entry: unknown): unknown =>
{
  return { ...specAssignment, entries: { [stringsName]: entry } };
};

describe('parseCheckAssignment', () =>
{
  it.each([
    { case: 'with the entry of a package below', assignment: specAssignment },
    { case: 'without an entry', assignment: { ...specAssignment, entries: {} } },
  ])('reads an assignment $case back whole', ({ assignment }) =>
  {
    expect(parseDocument(assignment)).toEqual({ success: true, value: assignment });
  });

  it('drops a field it does not know in every object of the assignment', () =>
  {
    const assignment = {
      ...specAssignment,
      ...specUnknownFields,
      // A run knows the field startedAt, so its own one stands last.
      run: { ...specUnknownFields, ...specRun },
      entries: {
        [stringsName]: {
          ...specHandedEntry,
          ...specUnknownFields,
          document: { ...specDocument, ...specUnknownFields },
        },
      },
    };

    expect(parseDocument(assignment)).toEqual({ success: true, value: specAssignment });
  });

  it.each([
    { case: 'another format version', assignment: { ...specAssignment, formatVersion: 2 }, field: 'formatVersion' },
    {
      case: 'a run that is queued',
      assignment: { ...specAssignment, run: { ...specRun, progress: 'queued' } },
      field: 'run.progress',
    },
    {
      case: 'a run without its versions below',
      assignment: { ...specAssignment, run: { ...specRun, dependencies: undefined } },
      field: 'run.dependencies',
    },
    {
      case: 'an assignment without the record of entries',
      assignment: { ...specAssignment, entries: undefined },
      field: 'entries',
    },
    {
      case: 'an entry with a key that is no hex digest',
      assignment: buildAssignmentWithEntry({ ...specHandedEntry, key: buildSignedUrl('key') }),
      field: 'entries.*.key',
    },
    {
      case: 'an http address of a document',
      assignment: buildAssignmentWithEntry({
        ...specHandedEntry,
        document: { ...specDocument, url: specDocument.url.replace('https:', 'http:') },
      }),
      field: 'entries.*.document.url',
    },
    {
      case: 'an http address of a packed file',
      assignment: buildAssignmentWithEntry({
        ...specHandedEntry,
        artifactUrls: { [typingFileName]: buildSignedUrl(typingFileName).replace('https:', 'http:') },
      }),
      field: 'entries.*.artifactUrls.*',
    },
    {
      case: 'a document without a size',
      assignment: buildAssignmentWithEntry({ ...specHandedEntry, document: { ...specDocument, sizeBytes: undefined } }),
      field: 'entries.*.document.sizeBytes',
    },
    {
      case: 'a version that is none of a package below',
      assignment: { ...specAssignment, run: { ...specRun, dependencies: { [stringsName]: 2 } } },
      field: 'run.dependencies.*',
    },
    {
      case: 'an entry under an address in place of a package name',
      assignment: { ...specAssignment, entries: { [specDocument.url]: specHandedEntry } },
      field: 'entries.*',
    },
  ])('refuses $case, and names the field without an address or a package', (testCase) =>
  {
    const parsed = parseDocument(testCase.assignment);

    expect(parsed).toEqual({ success: false, error: expect.stringContaining(`${testCase.field}: `) as unknown });
    expect(JSON.stringify(parsed)).not.toContain(SIGNATURE);
    expect(JSON.stringify(parsed)).not.toContain('files.example.com');
    expect(JSON.stringify(parsed)).not.toContain(stringsName);
  });

  it('takes entries up to their count', () =>
  {
    const buildAssignment = (count: number): unknown =>
    {
      const entries = Array.from({ length: count }, (_, index) => [`acme__part${index}`, specHandedEntry]);

      return { ...specAssignment, entries: Object.fromEntries(entries) as unknown };
    };

    expect(parseDocument(buildAssignment(ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT))).toMatchObject({ success: true });
    expect(parseDocument(buildAssignment(ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT + 1))).toEqual({
      success: false,
      error: `entries: holds more than ${ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT} entries`,
    });
  });

  it.each(['', '{', specDocument.url])('refuses the text %j, which is no JSON, and repeats none of it', (text) =>
  {
    const parsed = parseCheckAssignment(text);

    expect(parsed).toEqual({ success: false, error: expect.stringContaining('(root)') as unknown });
    expect(JSON.stringify(parsed)).not.toContain(SIGNATURE);
  });
});

describe('parseAssignment', () =>
{
  // With a record and a list under names an assignment of a check does not have.
  const sampleSchema = z.object({
    versions: z.record(packageNameSchema, versionSchema),
    handed: handedEntriesSchema,
    names: z.array(packageNameSchema),
  });
  const specSample = {
    versions: { [stringsName]: specPackageBelow.version },
    handed: { [stringsName]: specHandedEntry },
    names: [stringsName],
  };

  it('reads an assignment by the schema of its task', () =>
  {
    expect(parseAssignment(sampleSchema, JSON.stringify(specSample))).toEqual({ success: true, value: specSample });
  });

  it.each([
    { case: 'a missing field', sample: { ...specSample, handed: undefined }, field: 'handed' },
    { case: 'a value of a record', sample: { ...specSample, versions: { [stringsName]: 2 } }, field: 'versions.*' },
    {
      case: 'an address as the key of a record',
      sample: { ...specSample, versions: { [specDocument.url]: specPackageBelow.version } },
      field: 'versions.*',
    },
    {
      case: 'a field of a handed entry',
      sample: { ...specSample, handed: { [stringsName]: { ...specHandedEntry, key: SIGNATURE } } },
      field: 'handed.*.key',
    },
    {
      case: 'an address of a handed entry',
      sample: {
        ...specSample,
        handed: { [stringsName]: { ...specHandedEntry, artifactUrls: { [typingFileName]: SIGNATURE } } },
      },
      field: 'handed.*.artifactUrls.*',
    },
    { case: 'an entry of a list', sample: { ...specSample, names: [SIGNATURE] }, field: 'names.*' },
  ])('hides the key of each record, whatever its name, in the failure for $case', ({ sample, field }) =>
  {
    const parsed = parseAssignment(sampleSchema, JSON.stringify(sample));

    expect(parsed).toEqual({ success: false, error: expect.stringContaining(`${field}: `) as unknown });

    for (const secretText of [SIGNATURE, 'files.example.com', stringsName, typingFileName])
    {
      expect(JSON.stringify(parsed)).not.toContain(secretText);
    }
  });
});
