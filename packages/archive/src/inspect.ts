import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PublishedManifest } from '@rattlebell/contract/manifest';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import type { Integrity, SizedIntegrity } from '@rattlebell/contract/versions';

import type { ArchiveEntry, ArchiveEntrySiblingLink, ArchiveLedger, ArchiveRules } from './rules.ts';
import {
  admitArchiveEntry,
  buildArchiveRefusalError,
  checkCompressedArchiveSize,
  checkReadmeFile,
  checkSiblingLinkTargets,
  createArchiveLedger,
  getDecompressedMaxBytes,
  packageArchiveRules,
  parsePublishedManifestText,
} from './rules.ts';
import { buildStreamFailure, drainServedFile } from './served-file.ts';
import type { ArchiveEntryDecision, ArchiveVisitor, ArchiveWalkFailure } from './walk.ts';
import { walkArchive } from './walk.ts';

export type ArchiveReport = {
  manifest: PublishedManifest;
  integrity: Integrity;
};

type ArchiveBytes = {
  bytes: Buffer;
  integrity: Integrity;
};

export type ArchiveContents = {
  manifestText: string | null;
  // The bytes of the files of the archive in sum, as they will stand on disk.
  unpackedBytes: number;
  // Counts explicit directories and links too. The package writer emits regular files alone.
  entryCount: number;
  filePaths: Set<string>;
  siblingLinks: ArchiveEntrySiblingLink[];
};

export const ARCHIVE_DECOMPRESSED_MAX_BYTES = getDecompressedMaxBytes(packageArchiveRules.limits);

const ARCHIVE_STREAM_TEXT = 'the archive stream';

const findDrainedSizeFault = (params: {
  sizeBytes: number;
  expectedSizeBytes: number | null;
  rules: ArchiveRules;
}): BellError | null =>
{
  if (params.expectedSizeBytes !== null && params.sizeBytes > params.expectedSizeBytes)
  {
    return buildArchiveRefusalError(
      { kind: 'longer-than-expected', expectedSizeBytes: params.expectedSizeBytes },
      params.rules,
    );
  }

  return checkCompressedArchiveSize(params.sizeBytes, params.rules);
};

// Drains a served archive, and stops and refuses it as soon as its bytes pass the compressed limit of the rules or the
// expected size.
export const drainArchiveStream = async (params: {
  stream: Readable;
  rules: ArchiveRules;
  // The size the caller expects of the archive, such as the one the registry lists; null for none.
  expectedSizeBytes: number | null;
  writeChunk: (chunk: Buffer) => Promise<BellResult<null>>;
}): Promise<BellResult<SizedIntegrity>> =>
{
  const expectedSizeRefusal = params.expectedSizeBytes === null
    ? null
    : checkCompressedArchiveSize(params.expectedSizeBytes, params.rules);

  if (expectedSizeRefusal !== null)
  {
    params.stream.destroy();

    return { success: false, error: expectedSizeRefusal };
  }

  return drainServedFile({
    stream: params.stream,
    fileText: ARCHIVE_STREAM_TEXT,
    findSizeFault: (sizeBytes) =>
    {
      return findDrainedSizeFault({
        sizeBytes: sizeBytes,
        expectedSizeBytes: params.expectedSizeBytes,
        rules: params.rules,
      });
    },
    writeChunk: params.writeChunk,
  });
};

const gatherArchiveBytes = async (stream: Readable, rules: ArchiveRules): Promise<BellResult<ArchiveBytes>> =>
{
  const chunks: Buffer[] = [];
  const drained = await drainArchiveStream({
    stream: stream,
    rules: rules,
    expectedSizeBytes: null,
    writeChunk: (chunk) =>
    {
      chunks.push(chunk);

      return Promise.resolve({ success: true, value: null });
    },
  });

  if (!drained.success)
  {
    return drained;
  }

  return { success: true, value: { bytes: Buffer.concat(chunks), integrity: drained.value.integrity } };
};

// Admits each entry by the rules of the archive, sums the bytes of its files, and reads the manifest at the root.
const buildAdmissionVisitor = (
  ledger: ArchiveLedger,
  rules: ArchiveRules,
): ArchiveVisitor<ArchiveContents, BellError> =>
{
  let manifestText: string | null = null;

  return {
    decideEntry: (entry: ArchiveEntry): ArchiveEntryDecision<BellError> =>
    {
      const refusal = admitArchiveEntry(entry, ledger, rules);

      if (refusal !== null)
      {
        return { kind: 'refuse', refusal: refusal };
      }

      if (entry.kind === 'file' && entry.path === MANIFEST_FILE_NAME)
      {
        return { kind: 'read' };
      }

      return { kind: 'skip' };
    },
    takeEntryBytes: (_: ArchiveEntry, bytes: Buffer): 'continue' =>
    {
      manifestText = bytes.toString('utf8');

      return 'continue';
    },
    finish: (): ArchiveContents =>
    {
      return {
        manifestText: manifestText,
        unpackedBytes: ledger.totals.unpackedBytes,
        entryCount: ledger.totals.entryCount,
        filePaths: ledger.filePaths,
        siblingLinks: ledger.siblingLinks,
      };
    },
  };
};

export type ArchiveEntriesResult =
  | { success: true; value: ArchiveContents; }
  | { success: false; reason: 'refused'; error: BellError; }
  | { success: false; reason: 'source-failed'; error: BellError; };

const admissionWalkFailureToRefusal = (failure: ArchiveWalkFailure<BellError>, rules: ArchiveRules): BellError =>
{
  switch (failure.reason)
  {
    case 'compressed-too-large':
      return buildArchiveRefusalError({ kind: 'compressed-too-large' }, rules);
    case 'decompressed-too-large':
      return buildArchiveRefusalError({ kind: 'decompressed-too-large' }, rules);
    case 'unreadable':
      return buildArchiveRefusalError({ kind: 'unreadable', cause: failure.cause }, rules);
    case 'refused':
      return failure.refusal;
    case 'source-failed':
      throw new Error('A failed read of the source is no refusal of the archive.');
    case 'aborted':
      throw new Error('The walk of an archive without a signal ended as aborted.');
  }
};

export const readArchiveEntries = async (source: Readable, rules: ArchiveRules): Promise<ArchiveEntriesResult> =>
{
  const ledger = createArchiveLedger();
  const walked = await walkArchive({
    source: source,
    compression: rules.compression,
    limits: {
      compressedMaxBytes: rules.limits.compressedMaxBytes,
      decompressedMaxBytes: getDecompressedMaxBytes(rules.limits),
    },
    visitor: buildAdmissionVisitor(ledger, rules),
  });

  if (!walked.success && walked.failure.reason === 'source-failed')
  {
    return {
      success: false,
      reason: 'source-failed',
      error: buildStreamFailure(ARCHIVE_STREAM_TEXT, walked.failure.cause),
    };
  }

  if (!walked.success)
  {
    return { success: false, reason: 'refused', error: admissionWalkFailureToRefusal(walked.failure, rules) };
  }

  const linkRefusal = checkSiblingLinkTargets(ledger, rules);

  if (linkRefusal !== null)
  {
    return { success: false, reason: 'refused', error: linkRefusal };
  }

  return { success: true, value: walked.value };
};

export const inspectArchive = async (stream: Readable): Promise<BellResult<ArchiveReport>> =>
{
  const gathered = await gatherArchiveBytes(stream, packageArchiveRules);

  if (!gathered.success)
  {
    return gathered;
  }

  const contents = await readArchiveEntries(Readable.from([gathered.value.bytes]), packageArchiveRules);

  if (!contents.success)
  {
    return contents;
  }

  if (contents.value.manifestText === null)
  {
    return {
      success: false,
      error: {
        code: 'invalid-manifest',
        message: `The archive holds no ${MANIFEST_FILE_NAME} at its root.`,
        fix:
          `Add ${MANIFEST_FILE_NAME} at the root of the package folder, then pack the package with bell publish and publish it again.`,
      },
    };
  }

  const manifest = parsePublishedManifestText(contents.value.manifestText);

  if (!manifest.success)
  {
    return manifest;
  }

  const readmeRefusal = checkReadmeFile(manifest.value, contents.value.filePaths);

  if (readmeRefusal !== null)
  {
    return { success: false, error: readmeRefusal };
  }

  return {
    success: true,
    value: {
      manifest: manifest.value,
      integrity: gathered.value.integrity,
    },
  };
};
