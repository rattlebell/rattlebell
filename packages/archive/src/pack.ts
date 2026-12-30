import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PublishedManifest } from '@rattlebell/contract/manifest';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import { logicFolderNames, packageCratesFolderNames } from '@rattlebell/contract/source-folders';
import { findSourceLanguage } from '@rattlebell/contract/source-language';
import { attemptSystemCall } from '@rattlebell/contract/system-call';
import type { Integrity, Version } from '@rattlebell/contract/versions';
import type { WriteEntry } from 'tar';
import { Header, Pack, ReadEntry } from 'tar';

import { computeIntegrity } from './integrity.ts';
import type { ArchiveLedger, PackedManifest } from './rules.ts';
import {
  admitArchiveEntry,
  buildArchiveRefusalError,
  checkCompressedArchiveSize,
  checkReadmeFile,
  createArchiveLedger,
  holdsPackageManifest,
  isPackableFileName,
  packageArchiveRules,
  parsePackedManifestText,
} from './rules.ts';

export type PackedArchive = {
  bytes: Uint8Array;
  integrity: Integrity;
  manifest: PublishedManifest;
  entryPaths: string[];
  // The folders the pack left out because each is a package of its own, relative to the package folder.
  nestedPackagePaths: string[];
};

// One mtime for every entry, so the bytes of a pack never depend on the clock or the disk.
const PACKED_ENTRY_MTIME = new Date('1985-10-26T08:15:00.000Z');
const PACKED_FILE_MODE = 0o100644;
const GZIP_LEVEL = 9;
const GZIP_OS_BYTE_OFFSET = 9;
// zlib writes the OS it was built on into the header; 255 (unknown) makes the bytes equal on every platform.
const GZIP_OS_UNKNOWN = 255;

// Runs one read of the package folder. The error itself names the path that failed, since tar reads many files in one
// call; only the read of a file that is already open names none.
const attemptPackageRead = async <T>(folderPath: string, read: () => Promise<T>): Promise<BellResult<T>> =>
{
  const outcome = await attemptSystemCall(read);

  if (outcome.success)
  {
    return outcome;
  }

  const { error } = outcome;
  const failedPath = 'path' in error && typeof error.path === 'string' ? error.path : folderPath;

  return {
    success: false,
    error: {
      code: 'file-system-failed',
      message: `rattlebell could not read "${failedPath}" for the pack: the file system answered ${error.code}.`,
      fix:
        `Find why the file system answered ${error.code} for "${failedPath}", such as a folder of another user or a file a running build deleted. Fix that cause, or move "${failedPath}" out of the package folder, then run the same bell command again.`,
    },
  };
};

const loadPackedManifest = async (folderPath: string): Promise<BellResult<PackedManifest>> =>
{
  const manifestPath = path.join(folderPath, MANIFEST_FILE_NAME);
  let text: string;

  try
  {
    text = await readFile(manifestPath, 'utf8');
  }
  catch
  {
    return {
      success: false,
      error: {
        code: 'manifest-not-found',
        message: `The package folder "${folderPath}" holds no ${MANIFEST_FILE_NAME}.`,
        fix:
          `Create ${MANIFEST_FILE_NAME} at the root of the package folder "${folderPath}" with the name, version, description, and license of the package, then pack and publish it again.`,
      },
    };
  }

  return parsePackedManifestText(text);
};

// The compiler takes each AnTT file by its name below the logic folder. A segment that looks like an option
// or a response file makes it refuse the whole crate. Check new packs without changing the reading of old ones.
const findProofPathError = (entryPath: string): BellError | null =>
{
  if (findSourceLanguage(entryPath) !== 'antt')
  {
    return null;
  }

  const parts = entryPath.split('/');
  const isInCrateFolder = packageCratesFolderNames.some((folderName) => folderName === parts[0]);
  const [folder = '', ...names] = isInCrateFolder ? parts.slice(2) : parts;

  if (!logicFolderNames.includes(folder) || !names.some((name) => name.startsWith('-') || name.startsWith('@')))
  {
    return null;
  }

  return buildArchiveRefusalError({
    kind: 'entry-refused',
    entryPath: entryPath,
    cause: 'the compiler refuses a proof file or folder whose name starts with - or @',
  }, packageArchiveRules);
};

// Walks below the folder without following a link, children in code-unit order, and admits each packable file to the
// ledger. A package below the root is not walked, and its path joins nestedPackagePaths. Answers the first refusal or
// failed read.
const admitPackableFiles = async (params: {
  folderPath: string;
  relativeFolderPath: string;
  ledger: ArchiveLedger;
  nestedPackagePaths: string[];
  manifestSizeBytes: number;
}): Promise<BellError | null> =>
{
  // With the kind of each entry, so none that no pack holds is read: another command may have deleted it since.
  const entries = await attemptPackageRead(params.folderPath, () =>
  {
    return readdir(path.join(params.folderPath, params.relativeFolderPath), { withFileTypes: true });
  });

  if (!entries.success)
  {
    return entries.error;
  }

  if (params.relativeFolderPath !== '' && holdsPackageManifest(entries.value))
  {
    params.nestedPackagePaths.push(params.relativeFolderPath);

    return null;
  }

  for (const entry of entries.value.toSorted((left, right) => compareCodeUnits(left.name, right.name)))
  {
    const entryPath = params.relativeFolderPath === '' ? entry.name : `${params.relativeFolderPath}/${entry.name}`;

    // A symbolic link lands here too, since the listing reports the link and not its target.
    if (!entry.isFile() && !entry.isDirectory())
    {
      return admitArchiveEntry(
        { path: entryPath, kind: 'other', sizeBytes: 0, isExecutable: false },
        params.ledger,
        packageArchiveRules,
      );
    }

    if (entry.name.startsWith('.'))
    {
      continue;
    }

    if (entry.isDirectory())
    {
      const refusal = await admitPackableFiles({ ...params, relativeFolderPath: entryPath });

      if (refusal !== null)
      {
        return refusal;
      }

      continue;
    }

    if (!isPackableFileName(entry.name))
    {
      continue;
    }

    const proofPathError = findProofPathError(entryPath);

    if (proofPathError !== null)
    {
      return proofPathError;
    }

    const stats = await attemptPackageRead(params.folderPath, () => lstat(path.join(params.folderPath, entryPath)));

    if (!stats.success)
    {
      return stats.error;
    }

    const sizeBytes = entryPath === MANIFEST_FILE_NAME ? params.manifestSizeBytes : stats.value.size;
    // A pack writes every file with PACKED_FILE_MODE, which has no execute bit.
    const refusal = admitArchiveEntry(
      { path: entryPath, kind: 'file', sizeBytes: sizeBytes, isExecutable: false },
      params.ledger,
      packageArchiveRules,
    );

    if (refusal !== null)
    {
      return refusal;
    }
  }

  return null;
};

const fixPackedEntryMode = (entry: WriteEntry): void =>
{
  if (entry.stat !== undefined)
  {
    entry.stat.mode = PACKED_FILE_MODE;
  }
};

const buildDeterministicTarball = async (params: {
  folderPath: string;
  entryPaths: string[];
  manifestBytes: Buffer;
}): Promise<BellResult<Uint8Array>> =>
{
  const pack = new Pack({
    cwd: params.folderPath,
    portable: true,
    mtime: PACKED_ENTRY_MTIME,
    noDirRecurse: true,
    onWriteEntry: fixPackedEntryMode,
  });

  for (const entryPath of params.entryPaths)
  {
    if (entryPath !== MANIFEST_FILE_NAME)
    {
      pack.add(entryPath);
      continue;
    }

    // The tarball carries the published form of the manifest, while the file on disk keeps its path dependencies.
    const header = new Header({
      path: MANIFEST_FILE_NAME,
      mode: PACKED_FILE_MODE,
      size: params.manifestBytes.byteLength,
      mtime: PACKED_ENTRY_MTIME,
      type: 'File',
    });
    const entry = new ReadEntry(header);
    pack.add(entry);
    entry.end(params.manifestBytes);
  }

  pack.end();
  const tarBytes = await attemptPackageRead(params.folderPath, () => pack.concat());

  if (!tarBytes.success)
  {
    return tarBytes;
  }

  const gzipBytes = gzipSync(tarBytes.value, { level: GZIP_LEVEL });
  gzipBytes[GZIP_OS_BYTE_OFFSET] = GZIP_OS_UNKNOWN;

  return { success: true, value: new Uint8Array(gzipBytes) };
};

// A crate name holds only [a-z0-9_], so the name needs no escaping.
export const formatArchiveFileName = (name: PackageName, version: Version): string =>
{
  return `${name}-${version}.tgz`;
};

export const packPackageFolder = async (folderPath: string): Promise<BellResult<PackedArchive>> =>
{
  const packedManifest = await loadPackedManifest(folderPath);

  if (!packedManifest.success)
  {
    return packedManifest;
  }

  const manifestBytes = Buffer.from(packedManifest.value.text, 'utf8');
  const ledger = createArchiveLedger();
  const nestedPackagePaths: string[] = [];
  const refusal = await admitPackableFiles({
    folderPath: folderPath,
    relativeFolderPath: '',
    ledger: ledger,
    nestedPackagePaths: nestedPackagePaths,
    manifestSizeBytes: manifestBytes.byteLength,
  }) ?? checkReadmeFile(packedManifest.value.manifest, ledger.filePaths);

  if (refusal !== null)
  {
    return { success: false, error: refusal };
  }

  const entryPaths = [...ledger.filePaths].toSorted(compareCodeUnits);
  const tarball = await buildDeterministicTarball({
    folderPath: folderPath,
    entryPaths: entryPaths,
    manifestBytes: manifestBytes,
  });

  if (!tarball.success)
  {
    return tarball;
  }

  const bytes = tarball.value;
  const sizeRefusal = checkCompressedArchiveSize(bytes.byteLength, packageArchiveRules);

  if (sizeRefusal !== null)
  {
    return { success: false, error: sizeRefusal };
  }

  return {
    success: true,
    value: {
      bytes: bytes,
      integrity: computeIntegrity(bytes),
      manifest: packedManifest.value.manifest,
      entryPaths: entryPaths,
      nestedPackagePaths: nestedPackagePaths,
    },
  };
};
