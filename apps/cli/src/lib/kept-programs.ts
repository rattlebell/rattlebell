import { readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { FolderClaimHeld } from './folder-claim.ts';

import { dependencyCombinationSchema } from '@rattlebell/contract/checks';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { formatPackageDisplayName, packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import { attemptFileSystemCallTolerating, createFolder } from './file-system.ts';
import { formatClaimHolder, runInClaimedFolder } from './folder-claim.ts';
import { loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';

const requestedProgramsSchema = z.discriminatedUnion('kind', [
  // Also a program that only a later version brings.
  z.object({ kind: z.literal('every') }),
  z.object({ kind: z.literal('named'), names: z.array(programNameSchema).min(1) }),
]);

export type RequestedPrograms = z.infer<typeof requestedProgramsSchema>;

const keptCommandSchema = z.object({
  // Of the program, and so of its command and its link.
  name: programNameSchema,
  integrity: integritySchema,
  // The file the registry lists, or a build from the source on this machine.
  origin: z.enum(['proved', 'built']),
  // In the command folder of the call that made the link, which a later call may no longer have.
  linkPath: z.string().refine(isAbsolute, 'not an absolute path'),
});

export type KeptCommand = z.infer<typeof keptCommandSchema>;

const keptPackageSchema = z.object({
  registryUrl: z.string(),
  name: packageNameSchema,
  version: versionSchema,
  // The combination whose program set the commands come from.
  dependencies: dependencyCombinationSchema,
  requestedPrograms: requestedProgramsSchema,
  commands: z.array(keptCommandSchema),
});

// The record of one package whose programs stand as commands of the user.
export type KeptPackage = z.infer<typeof keptPackageSchema>;

type KeptPackageRecordLoaded = {
  kind: 'loaded';
  keptPackage: KeptPackage;
};

type KeptPackageRecordBroken = {
  kind: 'broken';
  name: PackageName;
  error: BellError;
};

export type KeptPackageRecord = KeptPackageRecordLoaded | KeptPackageRecordBroken;

// The changes of the records, lent to one bell at a time.
export type KeptPackageChanges = {
  saveKeptPackage: (keptPackage: KeptPackage) => Promise<BellResult<null>>;
  // A record already gone counts as deleted.
  deleteKeptPackage: (name: PackageName) => Promise<BellResult<null>>;
};

// One record per package, whichever registry it comes from, since a command has one name.
export type KeptPrograms = {
  // Sorted by package name. A broken record stands beside the others; only a folder nobody can list fails the whole.
  loadKeptPackages: () => Promise<BellResult<KeptPackageRecord[]>>;
  // Null for a package without a record.
  loadKeptPackage: (name: PackageName) => Promise<BellResult<KeptPackage | null>>;
  // Ends with kept-programs-busy, and never starts the run, while another bell holds the records.
  runExclusively: <T>(run: (changes: KeptPackageChanges) => Promise<BellResult<T>>) => Promise<BellResult<T>>;
};

export const KEPT_PROGRAMS_FOLDER_NAME = 'kept-programs';

const RECORD_FILE_EXTENSION = '.json';

const buildUnreadableRecordError = (filePath: string, systemCode: string): BellError =>
{
  return {
    code: 'file-system-failed',
    message:
      `rattlebell could not read its record of kept programs ${filePath}: the file system answered ${systemCode}.`,
    fix: `Make ${filePath} a file the current user can read, then run the same command again.`,
  };
};

// The links of a broken record have no owner any more, so a new add would find their names taken.
const buildBrokenRecordError = (params: {
  filePath: string;
  name: PackageName;
  fault: string;
}): BellError =>
{
  const displayName = formatPackageDisplayName(params.name);

  return {
    code: 'file-system-failed',
    message: `The record of the kept programs of ${displayName}, ${params.filePath}, is broken: ${params.fault}.`,
    fix:
      `Delete the commands of ${displayName}, which are links into the folder programs of RATTLEBELL_HOME, and ${params.filePath}, then run \`bell add -g ${displayName}\` again.`,
  };
};

const buildKeptProgramsBusyError = (claim: FolderClaimHeld): BellError =>
{
  return {
    code: 'kept-programs-busy',
    message: `Another bell changes the kept programs, ${formatClaimHolder(claim.pid)}.`,
    fix:
      `Wait until it has ended, then run the same command again. If no such run exists any more, delete ${claim.claimFilePath}, then run it again.`,
  };
};

// Null for a file that holds no record, such as the temporary file of an interrupted save.
const parseRecordFileName = (fileName: string): PackageName | null =>
{
  if (!fileName.endsWith(RECORD_FILE_EXTENSION))
  {
    return null;
  }

  const name = packageNameSchema.safeParse(fileName.slice(0, -RECORD_FILE_EXTENSION.length));

  return name.success ? name.data : null;
};

export const createKeptPrograms = (folderPath: string): KeptPrograms =>
{
  // The name of the crate, scope__name for a scoped package, holds only a-z, 0-9, and _.
  const getRecordFilePath = (name: PackageName): string =>
  {
    return join(folderPath, `${name}${RECORD_FILE_EXTENSION}`);
  };

  const loadKeptPackage = async (name: PackageName): Promise<BellResult<KeptPackage | null>> =>
  {
    const filePath = getRecordFilePath(name);
    const outcome = await loadJsonFile({ filePath: filePath, schema: keptPackageSchema });

    switch (outcome.kind)
    {
      case 'absent':
        return { success: true, value: null };
      case 'unreadable':
        return { success: false, error: buildUnreadableRecordError(filePath, outcome.systemCode) };
      case 'not-json':
        return {
          success: false,
          error: buildBrokenRecordError({ filePath: filePath, name: name, fault: 'it is not JSON' }),
        };
      case 'invalid':
        return {
          success: false,
          error: buildBrokenRecordError({ filePath: filePath, name: name, fault: outcome.issueList }),
        };
      case 'parsed':
        return outcome.value.name === name
          ? { success: true, value: outcome.value }
          : {
            success: false,
            error: buildBrokenRecordError({
              filePath: filePath,
              name: name,
              fault: `it names the package ${formatPackageDisplayName(outcome.value.name)}`,
            }),
          };
    }
  };

  const loadKeptPackages = async (): Promise<BellResult<KeptPackageRecord[]>> =>
  {
    const fileNames = await attemptFileSystemCallTolerating({
      action: 'list the folder',
      path: folderPath,
      toleratedSystemCodes: ['ENOENT'],
      call: () => readdir(folderPath),
    });

    if (!fileNames.success)
    {
      return fileNames;
    }

    const names = (fileNames.value ?? []).map(parseRecordFileName).filter((name) => name !== null);
    const records: KeptPackageRecord[] = [];

    for (const name of names.toSorted(compareCodeUnits))
    {
      const keptPackage = await loadKeptPackage(name);

      if (!keptPackage.success)
      {
        records.push({ kind: 'broken', name: name, error: keptPackage.error });
      }
      // Null here means the record went since the listing.
      else if (keptPackage.value !== null)
      {
        records.push({ kind: 'loaded', keptPackage: keptPackage.value });
      }
    }

    return { success: true, value: records };
  };

  const changes: KeptPackageChanges = {
    saveKeptPackage: async (keptPackage) =>
    {
      return saveJsonFileInPrivateFolder({ filePath: getRecordFilePath(keptPackage.name), value: keptPackage });
    },
    deleteKeptPackage: async (name) =>
    {
      const filePath = getRecordFilePath(name);
      const deleted = await attemptFileSystemCallTolerating({
        action: 'delete the record',
        path: filePath,
        toleratedSystemCodes: ['ENOENT'],
        call: () => unlink(filePath),
      });

      return deleted.success ? { success: true, value: null } : deleted;
    },
  };

  return {
    loadKeptPackages: loadKeptPackages,
    loadKeptPackage: loadKeptPackage,
    runExclusively: async (run) =>
    {
      const created = await createFolder({ folderPath: folderPath, mode: 0o700 });

      if (!created.success)
      {
        return created;
      }

      return runInClaimedFolder({
        folderPath: folderPath,
        buildHeldError: buildKeptProgramsBusyError,
        run: () => run(changes),
      });
    },
  };
};
