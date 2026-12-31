import { describe, expect, it } from 'vitest';

import type { ArtifactEntry, ArtifactEntryFault, ArtifactEntryInputs } from './artifact-entry.ts';
import type { Result } from './errors.ts';

import {
  brokenArtifactEntryInputs,
  buildInputsWithUnknownFields,
  buildSpecArtifact,
  buildSpecArtifactEntry,
  specArtifactEntry,
  specArtifactEntryInputs,
  specInternalCrateName,
  specMainCrateName,
  specPackageBelow,
  specUnknownFields,
} from './artifact-entry.fixtures.ts';
import {
  buildArtifactFileName,
  buildPlatformCheckArtifactEntryKey,
  buildPlatformCheckArtifactKey,
  parseArtifactEntry,
} from './artifact-entry.ts';
import { platformCheckCallerIdSchema, platformCheckResultFolderSchema } from './checks.ts';
import {
  ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT,
  ARTIFACT_ENTRY_CRATE_DEPENDENCY_MAX_COUNT,
  ARTIFACT_ENTRY_CRATE_MAX_COUNT,
  ARTIFACT_ENTRY_MAX_BYTES,
  ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
  ARTIFACT_ENTRY_PACKED_MAX_BYTES,
  ARTIFACT_ENTRY_PLAIN_MAX_BYTES,
} from './limits.ts';
import { crateNameSchema, libraryCrateNameSchema, listPackageNames } from './names.ts';

const parseDocument = (document: unknown): Result<ArtifactEntry, ArtifactEntryFault> =>
{
  return parseArtifactEntry(JSON.stringify(document));
};

const buildMalformed = (messagePart: string): unknown =>
{
  const message: unknown = expect.stringContaining(messagePart);

  return { success: false, error: { kind: 'malformed', message: message } };
};

const specArtifact = buildSpecArtifact(specMainCrateName, 'rtb');

const buildDocumentWithArtifact = (artifact: unknown): unknown =>
{
  return { ...specArtifactEntry, artifacts: [...specArtifactEntry.artifacts, artifact] };
};

const buildPackagesBelow = (count: number): ArtifactEntryInputs['packagesBelow'] =>
{
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`acme__part${index}`, specPackageBelow]));
};

const manyFaultyEntries = Array.from({ length: 200_000 }, () => 1);

describe('buildArtifactFileName', () =>
{
  it('puts the kind behind the name of a crate of a package and of the library', () =>
  {
    expect(buildArtifactFileName(specInternalCrateName, 'contracts.below')).toBe('acme__http___codec.contracts.below');
    expect(buildArtifactFileName(libraryCrateNameSchema.parse('std'), 'rti')).toBe('std.rti');
  });
});

describe('the keys of an entry below the folder of a checker task', () =>
{
  const task = {
    resultFolder: platformCheckResultFolderSchema.parse('platform-checks/results'),
    callerId: platformCheckCallerIdSchema.parse('AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c'),
  };

  it('key an artifact by the name of its file, and the document beside it', () =>
  {
    expect(buildPlatformCheckArtifactKey({ ...task, crateName: specInternalCrateName, kind: 'contracts.below' })).toBe(
      'platform-checks/results/AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c/artifacts/acme__http___codec.contracts.below.zst',
    );
    expect(buildPlatformCheckArtifactEntryKey(task)).toBe(
      'platform-checks/results/AROAEXAMPLEROLEID:4f6b2c1d9e8a4b7c/artifacts/entry.json',
    );
  });
});

describe('parseArtifactEntry', () =>
{
  it('reads a document of the required artifacts back whole', () =>
  {
    expect(parseDocument(specArtifactEntry)).toEqual({ success: true, value: specArtifactEntry });
  });

  it('keeps the artifacts an entry may lack', () =>
  {
    const document = {
      ...specArtifactEntry,
      artifacts: [
        ...specArtifactEntry.artifacts,
        specArtifact,
        buildSpecArtifact(specInternalCrateName, 'contracts.records'),
      ],
    };

    expect(parseDocument(document)).toEqual({ success: true, value: document });
  });

  it('drops a field it does not know in every object of the document', () =>
  {
    const document = {
      ...specArtifactEntry,
      ...specUnknownFields,
      inputs: buildInputsWithUnknownFields(),
      artifacts: specArtifactEntry.artifacts.map((artifact) =>
      {
        return {
          ...artifact,
          ...specUnknownFields,
          plain: { ...artifact.plain, ...specUnknownFields },
          packed: { ...artifact.packed, ...specUnknownFields },
        };
      }),
    };

    expect(parseDocument(document)).toEqual({ success: true, value: specArtifactEntry });
  });

  it.each(['mir', 'theorem.cache'])('passes over an artifact of the unknown kind %s', (kind) =>
  {
    expect(parseDocument(buildDocumentWithArtifact({ kind: kind, parts: 3 })))
      .toEqual({ success: true, value: specArtifactEntry });
  });

  it.each([
    { case: 'another format number', document: { ...specArtifactEntry, formatVersion: 2 } },
    { case: 'another format number and nothing else it knows', document: { formatVersion: 2 } },
    { case: 'another kind of entry', document: { ...specArtifactEntry, kind: 'test-build' } },
    {
      case: 'another distribution',
      document: {
        ...specArtifactEntry,
        inputs: {
          ...specArtifactEntryInputs,
          compiler: { ...specArtifactEntryInputs.compiler, distribution: 'somebody' },
        },
      },
    },
    {
      case: 'another target',
      document: {
        ...specArtifactEntry,
        inputs: {
          ...specArtifactEntryInputs,
          compiler: { ...specArtifactEntryInputs.compiler, target: 'riscv64-linux' },
        },
      },
    },
  ])('answers unknown for $case', (testCase) =>
  {
    expect(parseDocument(testCase.document)).toEqual({ success: false, error: { kind: 'unknown' } });
  });

  describe.each([specMainCrateName, specInternalCrateName])('without an artifact of %s', (crateName) =>
  {
    it.each(['rti', 'rtc', 'contracts', 'contracts.below', 'contracts.layouts', 'typing'])(
      'names the missing kind %s',
      (kind) =>
      {
        const artifacts = specArtifactEntry.artifacts.filter((artifact) =>
        {
          return artifact.crateName !== crateName || artifact.kind !== kind;
        });

        expect(parseDocument({ ...specArtifactEntry, artifacts: artifacts })).toEqual({
          success: false,
          error: { kind: 'incomplete', missingArtifacts: [{ crateName: crateName, kind: kind }] },
        });
      },
    );
  });

  it.each(['', '{', 'a text'])('answers malformed for the text %j, which is no JSON', (text) =>
  {
    expect(parseArtifactEntry(text)).toEqual(buildMalformed('(root)'));
  });

  it.each([
    ...[0, -1, 1.5, '1', null].map((formatVersion) =>
    {
      return {
        case: `the format number ${JSON.stringify(formatVersion)}`,
        document: { ...specArtifactEntry, formatVersion: formatVersion },
        message: 'formatVersion',
      };
    }),
    { case: 'a kind of entry that is no name', document: { ...specArtifactEntry, kind: 'A Proof' }, message: 'kind' },
    { case: 'null among the artifacts', document: buildDocumentWithArtifact(null), message: 'artifacts.12' },
    {
      case: 'an artifact without a kind',
      document: buildDocumentWithArtifact({ ...specArtifact, kind: undefined }),
      message: 'artifacts.12.kind',
    },
    ...['../rti', 'a/b', '', 'k'.repeat(65)].map((kind) =>
    {
      return {
        case: `an artifact of the kind ${JSON.stringify(kind)}`,
        document: buildDocumentWithArtifact({ ...specArtifact, kind: kind }),
        message: 'artifacts.12.kind',
      };
    }),
    ...['../rti', 'k'.repeat(65)].map((kind) =>
    {
      return {
        case: `an artifact of the kind ${JSON.stringify(kind)} and nothing else`,
        document: buildDocumentWithArtifact({ kind: kind }),
        message: 'artifacts.12.kind',
      };
    }),
    {
      case: 'a malformed hash of an artifact',
      document: buildDocumentWithArtifact({ ...specArtifact, plain: { integrity: 'sha256-abc', sizeBytes: 1 } }),
      message: 'artifacts.12.plain.integrity',
    },
    {
      case: 'a malformed hash beside an artifact of an unknown kind',
      document: {
        ...specArtifactEntry,
        artifacts: [{ kind: 'mir' }, { ...specArtifact, plain: { integrity: 'sha256-abc', sizeBytes: 1 } }],
      },
      message: 'artifacts.1.plain.integrity',
    },
    {
      case: 'a packed artifact without a byte',
      document: buildDocumentWithArtifact({ ...specArtifact, packed: { ...specArtifact.packed, sizeBytes: 0 } }),
      message: 'artifacts.12.packed.sizeBytes',
    },
    {
      case: 'a malformed hash of the tarball',
      document: { ...specArtifactEntry, inputs: { ...specArtifactEntryInputs, integrity: 'sha256-abc' } },
      message: 'inputs.integrity',
    },
    ...['../key', '3C'.repeat(32), '3c'.repeat(31)].map((key) =>
    {
      return {
        case: `the key ${JSON.stringify(key)}, which is no hex digest`,
        document: { ...specArtifactEntry, key: key },
        message: 'key',
      };
    }),
    {
      case: 'an artifact of a crate the inputs do not name',
      document: buildDocumentWithArtifact(buildSpecArtifact(crateNameSchema.parse('acme__strings'), 'rti')),
      message: 'an artifact is of a crate the inputs do not name',
    },
    {
      case: 'two artifacts of one crate and one kind',
      document: buildDocumentWithArtifact(buildSpecArtifact(specMainCrateName, 'rti')),
      message: 'two artifacts of one crate have one kind',
    },
  ])('answers malformed for $case', (testCase) =>
  {
    expect(parseDocument(testCase.document)).toEqual(buildMalformed(testCase.message));
  });

  it.each(brokenArtifactEntryInputs)('answers malformed for inputs where $message', (testCase) =>
  {
    expect(parseDocument({ ...specArtifactEntry, inputs: testCase.inputs })).toEqual(buildMalformed(testCase.message));
  });

  it('takes artifacts up to their count, the ones of an unknown kind included', () =>
  {
    const unknownArtifacts = Array.from(
      { length: ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT - specArtifactEntry.artifacts.length },
      () => ({ kind: 'mir' }),
    );
    const artifacts = [...specArtifactEntry.artifacts, ...unknownArtifacts];

    expect(parseDocument({ ...specArtifactEntry, artifacts: artifacts }))
      .toEqual({ success: true, value: specArtifactEntry });
    expect(parseDocument({ ...specArtifactEntry, artifacts: [...artifacts, { kind: 'mir' }] }))
      .toEqual(buildMalformed('artifacts'));
  });

  it.each([
    {
      case: 'crates',
      maxCount: ARTIFACT_ENTRY_CRATE_MAX_COUNT,
      buildInputs: (count: number): ArtifactEntryInputs =>
      {
        const internalCrates = Array.from({ length: count - 1 }, (_, index) =>
        {
          return { name: crateNameSchema.parse(`acme__http___part${index}`), dependencyNames: [] };
        });

        return {
          ...specArtifactEntryInputs,
          crates: [{ name: specMainCrateName, dependencyNames: [] }, ...internalCrates],
        };
      },
      message: 'inputs.crates: ',
    },
    {
      case: 'dependencies of one crate',
      maxCount: ARTIFACT_ENTRY_CRATE_DEPENDENCY_MAX_COUNT,
      buildInputs: (count: number): ArtifactEntryInputs =>
      {
        const packagesBelow = buildPackagesBelow(count);

        return {
          ...specArtifactEntryInputs,
          crates: [{ name: specMainCrateName, dependencyNames: listPackageNames(packagesBelow) }],
          packagesBelow: packagesBelow,
        };
      },
      message: 'inputs.crates.0.dependencyNames: ',
    },
    {
      case: 'packages below',
      maxCount: ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT,
      buildInputs: (count: number): ArtifactEntryInputs =>
      {
        return {
          ...specArtifactEntryInputs,
          crates: [{ name: specMainCrateName, dependencyNames: [] }],
          packagesBelow: buildPackagesBelow(count),
        };
      },
      message: 'inputs.packagesBelow: ',
    },
  ])('takes $case up to their count', (testCase) =>
  {
    const fullEntry = buildSpecArtifactEntry(testCase.buildInputs(testCase.maxCount));
    const overfullEntry = buildSpecArtifactEntry(testCase.buildInputs(testCase.maxCount + 1));

    expect(parseDocument(fullEntry)).toEqual({ success: true, value: fullEntry });
    expect(parseDocument(overfullEntry)).toEqual(buildMalformed(testCase.message));
  });

  it.each([
    {
      case: 'crates',
      document: { ...specArtifactEntry, inputs: { ...specArtifactEntryInputs, crates: manyFaultyEntries } },
      message: 'inputs.crates: ',
    },
    {
      case: 'dependencies of one crate',
      document: {
        ...specArtifactEntry,
        inputs: {
          ...specArtifactEntryInputs,
          crates: [{ name: specMainCrateName, dependencyNames: manyFaultyEntries }],
        },
      },
      message: 'inputs.crates.0.dependencyNames: ',
    },
    {
      case: 'packages below',
      document: {
        ...specArtifactEntry,
        inputs: {
          ...specArtifactEntryInputs,
          packagesBelow: Object.fromEntries(Array.from({ length: 90_000 }, (_, index) => [`p${index}`, 1])),
        },
      },
      message: 'inputs.packagesBelow: ',
    },
    {
      case: 'artifacts',
      document: { ...specArtifactEntry, artifacts: manyFaultyEntries },
      message: 'artifacts: ',
    },
  ])('answers malformed for a very long list of faulty $case, and parses none of them', (testCase) =>
  {
    const text = JSON.stringify(testCase.document);

    expect(text.length).toBeLessThan(ARTIFACT_ENTRY_MAX_BYTES);
    expect(parseArtifactEntry(text)).toEqual(buildMalformed(testCase.message));
  });

  it.each(
    [
      { form: 'plain', maxBytes: ARTIFACT_ENTRY_PLAIN_MAX_BYTES, message: 'the artifacts are too large' },
      { form: 'packed', maxBytes: ARTIFACT_ENTRY_PACKED_MAX_BYTES, message: 'the packed artifacts are too large' },
    ] as const,
  )('takes $form artifacts up to the bound of their sum', ({ form, maxBytes, message }) =>
  {
    const heldBytes = specArtifactEntry.artifacts.reduce((sum, artifact) => sum + artifact[form].sizeBytes, 0);
    const buildSizedDocument = (sumBytes: number): unknown =>
    {
      return buildDocumentWithArtifact({
        ...specArtifact,
        [form]: { ...specArtifact[form], sizeBytes: sumBytes - heldBytes },
      });
    };

    expect(parseDocument(buildSizedDocument(maxBytes))).toMatchObject({ success: true });
    expect(parseDocument(buildSizedDocument(maxBytes + 1))).toEqual(buildMalformed(message));
  });

  it('takes a text up to its bound in bytes, not in characters', () =>
  {
    const buildPaddedText = (sizeBytes: number): string =>
    {
      // The euro sign takes three bytes.
      const text = JSON.stringify({ ...specArtifactEntry, note: '€' });
      const missingBytes = sizeBytes - new TextEncoder().encode(text).length;

      return text.replace('€', `€${'a'.repeat(missingBytes)}`);
    };
    const longText = buildPaddedText(ARTIFACT_ENTRY_MAX_BYTES + 1);

    expect(parseArtifactEntry(buildPaddedText(ARTIFACT_ENTRY_MAX_BYTES)))
      .toEqual({ success: true, value: specArtifactEntry });
    expect(longText.length).toBeLessThan(ARTIFACT_ENTRY_MAX_BYTES);
    expect(parseArtifactEntry(longText)).toEqual(buildMalformed('the document is larger than'));
  });
});
