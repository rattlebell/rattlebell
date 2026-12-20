import { Readable } from 'node:stream';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PublishedManifest } from '@rattlebell/contract/manifest';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import type { Integrity } from '@rattlebell/contract/versions';

import { computeIntegrity } from './integrity.ts';
import type { ArchiveEntry, ArchiveRules } from './rules.ts';
import {
  admitArchiveEntry,
  buildArchiveRefusalError,
  checkCompressedArchiveSize,
  createArchiveLedger,
  getDecompressedMaxBytes,
  packageArchiveRules,
  parsePublishedManifestText,
} from './rules.ts';
import type { ArchiveEntryDecision, ArchiveVisitor, ArchiveWalkFailure } from './walk.ts';
import { walkArchive } from './walk.ts';

export type ArchiveReport = {
  manifest: PublishedManifest;
  integrity: Integrity;
};

export type ArchiveBytes = {
  bytes: Buffer;
  integrity: Integrity;
};

export type ArchiveContents = {
  manifestText: string | null;
};

export const ARCHIVE_DECOMPRESSED_MAX_BYTES = getDecompressedMaxBytes(packageArchiveRules.limits);

const buildStreamFailure = (cause: string): BellError =>
{
  return {
    code: 'internal',
    message: `Reading the archive stream failed: ${cause}.`,
    fix:
      'Run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

export const gatherArchiveBytes = (stream: Readable, rules: ArchiveRules): Promise<BellResult<ArchiveBytes>> =>
{
  return new Promise((resolve) =>
  {
    const chunks: Buffer[] = [];
    let byteCount = 0;
    let settled = false;

    const settle = (result: BellResult<ArchiveBytes>): void =>
    {
      if (settled)
      {
        return;
      }

      settled = true;
      stream.off('data', onData);
      stream.off('end', onEnd);
      resolve(result);
    };

    const onData = (chunk: Buffer | string): void =>
    {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      byteCount += buffer.length;
      const sizeRefusal = checkCompressedArchiveSize(byteCount, rules);

      if (sizeRefusal !== null)
      {
        settle({ success: false, error: sizeRefusal });
        stream.destroy();

        return;
      }

      chunks.push(buffer);
    };

    const onEnd = (): void =>
    {
      const bytes = Buffer.concat(chunks);

      settle({ success: true, value: { bytes: bytes, integrity: computeIntegrity(bytes) } });
    };

    // Stays attached after the settle, so an error of the destroyed stream is never unhandled.
    stream.on('error', (error: Error) =>
    {
      settle({ success: false, error: buildStreamFailure(error.message) });
    });
    stream.on('data', onData);
    stream.on('end', onEnd);
  });
};

// Admits each entry by the rules of the archive and reads the manifest at the root.
const buildAdmissionVisitor = (rules: ArchiveRules): ArchiveVisitor<ArchiveContents, BellError> =>
{
  const ledger = createArchiveLedger();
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
      return { manifestText: manifestText };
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
  const walked = await walkArchive({
    source: source,
    compression: rules.compression,
    limits: {
      compressedMaxBytes: rules.limits.compressedMaxBytes,
      decompressedMaxBytes: getDecompressedMaxBytes(rules.limits),
    },
    visitor: buildAdmissionVisitor(rules),
  });

  if (walked.success)
  {
    return { success: true, value: walked.value };
  }

  if (walked.failure.reason === 'source-failed')
  {
    return { success: false, reason: 'source-failed', error: buildStreamFailure(walked.failure.cause) };
  }

  return { success: false, reason: 'refused', error: admissionWalkFailureToRefusal(walked.failure, rules) };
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

  return {
    success: true,
    value: {
      manifest: manifest.value,
      integrity: gathered.value.integrity,
    },
  };
};
