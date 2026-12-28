import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';

import { decodeUtf8Text } from '@rattlebell/contract/utf8-text';
import { crateRootFilePaths } from '@rattlebell/proof-system/proof-project';

import type { ForeignFile, ForeignFiles, ForeignFolder, ForeignPackage, ForeignRoot } from './foreign/package.ts';
import type { ForeignFormat } from './formats.ts';
import type { DiskFacts, PathPackage, ProbedFolder } from './import-draft.ts';

import {
  ABSENT_SYSTEM_CODES,
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  findInNearestFolder,
  loadEntryStats,
} from '../lib/file-system.ts';
import { formatByteSize } from '../lib/format-byte-size.ts';
import { loadPathManifest, toProjectRelativePath } from '../lib/project.ts';
import { refuseForeignManifest } from './foreign/package.ts';
import { findForeignFormat, foreignFormats } from './formats.ts';
import { parseNamedRootPath } from './import-draft.ts';

const FOREIGN_FILE_MAX_BYTES = 1_048_576;

const readNamesText = foreignFormats.map((format) => format.fileName).join(', ');

export type LoadedForeignFiles = {
  format: ForeignFormat;
  files: ForeignFiles;
  // The files of other formats in the current folder that stay unread, only where the call named none.
  unreadManifests: string[];
};

// null where no regular file stands at the path: a link and a folder are passed over.
const loadForeignFile = async (cwd: string, filePath: string): Promise<BellResult<ForeignFile | null>> =>
{
  const stats = await loadEntryStats(filePath);

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value === null || !stats.value.isFile())
  {
    return { success: true, value: null };
  }

  const path = toProjectRelativePath(cwd, filePath);

  if (stats.value.size > FOREIGN_FILE_MAX_BYTES)
  {
    return refuseForeignManifest({
      file: path,
      problem: `it is larger than ${formatByteSize(FOREIGN_FILE_MAX_BYTES)}, the most bell reads of such a file`,
      fix: `Check whether ${path} is the project file it is named after, or write rattlebell.json by hand.`,
    });
  }

  const bytes = await attemptFileSystemCall({ action: 'read', path: filePath, call: () => readFile(filePath) });

  if (!bytes.success)
  {
    return bytes;
  }

  const text = decodeUtf8Text(bytes.value);

  if (text === null)
  {
    return refuseForeignManifest({
      file: path,
      problem: 'it is not UTF-8 text',
      fix: `Save ${path} as UTF-8, then run the command again.`,
    });
  }

  return {
    success: true,
    value: {
      path: path,
      text: text.replace(/^\uFEFF/u, ''),
      currentFolderPath: toProjectRelativePath(dirname(filePath), cwd),
    },
  };
};

type FoundForeignFile = {
  format: ForeignFormat;
  filePath: string;
  file: ForeignFile;
  // The names of further formats that stand in the current folder; empty where the call named the file.
  otherFileNames: string[];
};

const loadNamedFile = async (cwd: string, from: string): Promise<BellResult<FoundForeignFile>> =>
{
  const filePath = resolve(cwd, from);
  const stats = await loadEntryStats(filePath);

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value === null)
  {
    return {
      success: false,
      error: {
        code: 'foreign-manifest-not-found',
        message: `No file stands at ${filePath}, which bell init --from was to read.`,
        fix: `Correct the path. bell init --from reads a file named ${readNamesText}.`,
      },
    };
  }

  const format = findForeignFormat(basename(filePath));

  if (format === null)
  {
    return refuseForeignManifest({
      file: from,
      problem: 'its name is none of a project file bell reads',
      fix: `Run bell init --from with a file named ${readNamesText}.`,
    });
  }

  const file = await loadForeignFile(cwd, filePath);

  if (!file.success)
  {
    return file;
  }

  if (file.value === null)
  {
    return refuseForeignManifest({
      file: from,
      problem: 'it is no regular file',
      fix: 'Run bell init --from with the path of the file itself, not of a folder or a link.',
    });
  }

  return {
    success: true,
    value: { format: format, filePath: filePath, file: file.value, otherFileNames: [] },
  };
};

const findFirstFile = async (cwd: string): Promise<BellResult<FoundForeignFile>> =>
{
  const standingFormats: ForeignFormat[] = [];

  for (const format of foreignFormats)
  {
    const stats = await loadEntryStats(join(cwd, format.fileName));

    if (!stats.success)
    {
      return stats;
    }

    if (stats.value?.isFile() === true)
    {
      standingFormats.push(format);
    }
  }

  const [first, ...others] = standingFormats;

  if (first === undefined)
  {
    return {
      success: false,
      error: {
        code: 'foreign-manifest-not-found',
        message: `The folder ${cwd} holds no project file of another Rattle tool that bell reads.`,
        fix:
          `Run bell init --from in a folder that holds one of ${readNamesText}, or name the file: bell init --from <file>. Without --from, bell init creates rattlebell.json from the name of the folder.`,
      },
    };
  }

  const named = await loadNamedFile(cwd, first.fileName);

  return named.success
    ? { success: true, value: { ...named.value, otherFileNames: others.map((format) => format.fileName) } }
    : named;
};

const loadCompanionFiles = async (cwd: string, found: FoundForeignFile): Promise<BellResult<ForeignFile[]>> =>
{
  const folderPath = dirname(found.filePath);
  const companions: ForeignFile[] = [];

  for (const fileName of found.format.companionFileNames)
  {
    const companion = await loadForeignFile(cwd, join(folderPath, fileName));

    if (!companion.success)
    {
      return companion;
    }

    if (companion.value !== null)
    {
      companions.push(companion.value);
    }
  }

  const { nearestFileName } = found.format;

  if (nearestFileName === null)
  {
    return { success: true, value: companions };
  }

  // A failure ends the walk too, as the value it found.
  const nearest = await findInNearestFolder(folderPath, async (candidatePath) =>
  {
    const file = await loadForeignFile(cwd, join(candidatePath, nearestFileName));

    return file.success && file.value === null ? null : file;
  });

  if (nearest === null)
  {
    return { success: true, value: companions };
  }

  if (!nearest.value.success)
  {
    return nearest.value;
  }

  return {
    success: true,
    value: nearest.value.value === null ? companions : [...companions, nearest.value.value],
  };
};

// The named file, or the first one bell knows in the current folder, with what is read beside it.
export const loadForeignFiles = async (params: {
  cwd: string;
  // null looks for one.
  from: string | null;
}): Promise<BellResult<LoadedForeignFiles>> =>
{
  const found = params.from === null
    ? await findFirstFile(params.cwd)
    : await loadNamedFile(params.cwd, params.from);

  if (!found.success)
  {
    return found;
  }

  const companions = await loadCompanionFiles(params.cwd, found.value);

  if (!companions.success)
  {
    return companions;
  }

  const readPaths = companions.value.map((file) => file.path);

  return {
    success: true,
    value: {
      format: found.value.format,
      files: [found.value.file, ...companions.value],
      unreadManifests: found.value.otherFileNames.filter((fileName) => !readPaths.includes(fileName)),
    },
  };
};

const resolveForeignFolder = (cwd: string, folder: ForeignFolder): string =>
{
  return resolve(cwd, dirname(folder.file), folder.path);
};

const loadPathPackage = async (folderPath: string): Promise<PathPackage> =>
{
  const manifest = await loadPathManifest(folderPath);

  if (manifest.success)
  {
    return { kind: 'found', name: manifest.value.name, version: manifest.value.version };
  }

  return manifest.error.code === 'manifest-not-found'
    ? { kind: 'absent' }
    : { kind: 'invalid', error: manifest.error };
};

const listStatedRootPaths = (root: ForeignRoot): string[] =>
{
  if (root.kind === 'sought')
  {
    return root.paths;
  }

  const path = parseNamedRootPath(root.path);

  // Node.js throws on a path with a null byte, where no file can stand.
  return path === null || path.includes('\0') ? [] : [path];
};

const listStandingRootPaths = async (cwd: string, paths: string[]): Promise<BellResult<string[]>> =>
{
  const standingPaths: string[] = [];

  for (const path of new Set(paths))
  {
    const filePath = join(cwd, path);
    const stats = await attemptFileSystemCallTolerating({
      action: 'read the type of',
      path: filePath,
      toleratedSystemCodes: [...ABSENT_SYSTEM_CODES, 'ENAMETOOLONG'],
      call: () => lstat(filePath),
    });

    if (!stats.success)
    {
      return stats;
    }

    if (stats.value !== null && !stats.value.isDirectory())
    {
      standingPaths.push(path);
    }
  }

  return { success: true, value: standingPaths };
};

export const probeForeignFolder = async (cwd: string, folder: ForeignFolder): Promise<ProbedFolder> =>
{
  const folderPath = resolveForeignFolder(cwd, folder);

  return { path: toProjectRelativePath(cwd, folderPath), pathPackage: await loadPathPackage(folderPath) };
};

export const probeForeignPackage = async (
  cwd: string,
  foreignPackage: ForeignPackage,
): Promise<BellResult<DiskFacts>> =>
{
  const standingRootPaths = await listStandingRootPaths(cwd, [
    ...listStatedRootPaths(foreignPackage.root),
    ...crateRootFilePaths,
  ]);

  if (!standingRootPaths.success)
  {
    return standingRootPaths;
  }

  return {
    success: true,
    value: {
      standingRootPaths: standingRootPaths.value,
      otherCrates: foreignPackage.otherCrates.map((crate) =>
      {
        const folderPath = resolveForeignFolder(cwd, crate.folder);

        return { crateName: crate.crateName, path: toProjectRelativePath(cwd, folderPath) };
      }),
    },
  };
};
