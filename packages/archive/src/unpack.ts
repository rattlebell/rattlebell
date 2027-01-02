import { createReadStream } from 'node:fs';
import fs, { link, mkdir, symlink } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';

import { extract } from 'tar/core';
import type { ReadEntry } from 'tar/core';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveEntrySiblingLink, ArchiveRefusal, ArchiveRules } from './rules.ts';

import { createArchiveDecompressor } from './decompress.ts';
import { drainArchiveStream, readArchiveEntries } from './inspect.ts';
import { buildArchiveRefusalError, packageArchiveRules } from './rules.ts';
import { attemptFileWrite, spoolServedFile } from './served-file.ts';
import { writePackageFiles } from './unpack-package.ts';
import { tarReadOptions, toArchiveEntry } from './walk.ts';

const UNPACKED_ARCHIVE_TEXT = 'the unpacked archive';

const attemptArchiveWrite = <T>(call: () => Promise<T>): Promise<BellResult<T>> =>
{
  return attemptFileWrite(UNPACKED_ARCHIVE_TEXT, call);
};

const isFileOrDirectory = (readEntry: ReadEntry): boolean =>
{
  const kind = toArchiveEntry(readEntry).kind;

  return kind === 'file' || kind === 'directory';
};

const extractArchiveFile = async (params: {
  archiveFilePath: string;
  targetFolderPath: string;
  rules: ArchiveRules;
  packageFiles: Set<string> | null;
}): Promise<void> =>
{
  const source = createReadStream(params.archiveFilePath);
  const decompressor = createArchiveDecompressor(params.rules.compression);
  source.on('error', (error) => decompressor.destroy(error));

  try
  {
    source.pipe(decompressor);

    if (params.packageFiles !== null)
    {
      await writePackageFiles(decompressor, params.targetFolderPath, params.packageFiles);

      return;
    }

    // Write only files and folders here. Each link has an admitted sibling target, created before the link.
    await extract({
      ...tarReadOptions,
      fs: fs,
      input: decompressor,
      cwd: resolve(params.targetFolderPath),
      preservePaths: false,
      preserveOwner: false,
      fmode: 0o644,
      dmode: 0o755,
      processUmask: 0o022,
      umask: 0o022,
      filter: (_, entry) => isFileOrDirectory(entry),
    });
  }
  finally
  {
    // At an end marker the reader finishes without asking for the rest of the compressed file.
    source.unpipe(decompressor);
    source.destroy();
    decompressor.destroy();
  }
};

// The folder of each link exists, because its target stands in it. Windows lets most users make no symbolic link, so
// there each link is a hard link, also for a user who may make one.
const createSiblingLinks = async (siblingLinks: ArchiveEntrySiblingLink[], targetFolderPath: string): Promise<void> =>
{
  for (const siblingLink of siblingLinks)
  {
    const linkPath = join(targetFolderPath, siblingLink.path);

    if (process.platform === 'win32')
    {
      await link(join(targetFolderPath, siblingLink.targetPath), linkPath);
    }
    else
    {
      await symlink(basename(siblingLink.targetPath), linkPath);
    }
  }
};

type ArchiveSpool = {
  stream: Readable;
  // A path where no file stands yet.
  archiveFilePath: string;
  expectedIntegrity: Integrity;
  // The size the caller expects of the archive, such as the one the registry lists; null for none.
  expectedSizeBytes: number | null;
  rules: ArchiveRules;
};

// Spools the archive into its file and compares its integrity, reading no entry. Deletes nothing: a refused archive
// leaves its file, whole or in part, to the caller.
export const spoolVerifiedArchive = (params: ArchiveSpool): Promise<BellResult<null>> =>
{
  return spoolServedFile({
    stream: params.stream,
    filePath: params.archiveFilePath,
    fileText: UNPACKED_ARCHIVE_TEXT,
    drain: (writeChunk) =>
    {
      return drainArchiveStream({
        stream: params.stream,
        rules: params.rules,
        expectedSizeBytes: params.expectedSizeBytes,
        writeChunk: writeChunk,
      });
    },
    findMismatch: (actual) =>
    {
      if (actual.integrity === params.expectedIntegrity)
      {
        return null;
      }

      const refusal: ArchiveRefusal = {
        kind: 'integrity-mismatch',
        actualIntegrity: actual.integrity,
        expectedIntegrity: params.expectedIntegrity,
      };

      return buildArchiveRefusalError(refusal, params.rules);
    },
  });
};

// Spools the archive into its file, compares the integrity before it reads a single entry, admits every entry, lets
// the caller check the unpacked size, and only then writes the target folder. Deletes nothing: the caller hands it a
// fresh folder for the archive file and the target, and deletes that folder whatever it answers.
export const unpackArchive = async (
  params: ArchiveSpool & {
    targetFolderPath: string;
    // Runs once every entry is admitted, before the first file is written; an error is answered as it is.
    validateUnpackedSize: (unpackedBytes: number) => Promise<BellError | null>;
  },
): Promise<BellResult<null>> =>
{
  const spooled = await spoolVerifiedArchive(params);

  if (!spooled.success)
  {
    return spooled;
  }

  const contents = await readArchiveEntries(createReadStream(params.archiveFilePath), params.rules);

  if (!contents.success)
  {
    return contents;
  }

  const sizeRefusal = await params.validateUnpackedSize(contents.value.unpackedBytes);

  if (sizeRefusal !== null)
  {
    return { success: false, error: sizeRefusal };
  }

  const created = await attemptArchiveWrite(() => mkdir(params.targetFolderPath, { recursive: true }));

  if (!created.success)
  {
    return created;
  }

  // What bell packs is a list of regular files. In a fresh tree they can share the work of making their folders.
  // Keep tar's checks for existing trees, its Windows name handling and its treatment of explicit directories.
  const filesOnly = params.rules === packageArchiveRules && contents.value.entryCount === contents.value.filePaths.size;
  const freshTree = created.value !== undefined && process.platform !== 'win32';
  const extracted = await attemptArchiveWrite(() =>
    extractArchiveFile({
      archiveFilePath: params.archiveFilePath,
      targetFolderPath: params.targetFolderPath,
      rules: params.rules,
      packageFiles: freshTree && filesOnly ? contents.value.filePaths : null,
    })
  );

  if (!extracted.success)
  {
    return extracted;
  }

  const linked = await attemptArchiveWrite(() =>
    createSiblingLinks(contents.value.siblingLinks, params.targetFolderPath)
  );

  if (!linked.success)
  {
    return linked;
  }

  return { success: true, value: null };
};
