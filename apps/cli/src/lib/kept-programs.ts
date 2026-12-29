import { isAbsolute, join } from 'node:path';

import { z } from 'zod';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import { dependencyCombinationSchema } from '@rattlebell/contract/checks';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { formatPackageDisplayName, packageNameSchema, programNameSchema } from '@rattlebell/contract/names';
import { integritySchema, versionSchema } from '@rattlebell/contract/versions';

import { createFolder, deleteEntry, listFolderEntries, loadEntryStats } from './file-system.ts';
import { runInClaimedFolder } from './folder-claim.ts';
import { buildUnreadableFileError, loadJsonFile, saveJsonFileInPrivateFolder } from './json-file.ts';

export const requestedProgramsSchema = z.discriminatedUnion('kind', [
  // Also a program that only a later version brings.
  z.object({ kind: z.literal('every') }),
  z.object({ kind: z.literal('named'), names: z.array(programNameSchema).min(1) }),
]);

export type RequestedPrograms = z.infer<typeof requestedProgramsSchema>;

const keptCommandSchema = z.object({
  // Of the program, and so of its command and its link.
  name: programNameSchema,
  // Of the link, in the command folder of the call that made it, which a later call may no longer have.
  path: z.string().refine(isAbsolute, 'not an absolute path'),
  // The file the registry lists, or a build from the source on this machine.
  origin: z.enum(['proved', 'built']),
  integrity: integritySchema,
});

// The results of the -g commands name a command in this form too.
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

export type KeptPackageRecord = {
  name: PackageName;
  // The error of a broken record.
  keptPackage: BellResult<KeptPackage>;
};

// The changes of the records, lent to one bell at a time.
export type KeptPackageChanges = {
  saveKeptPackage: (keptPackage: KeptPackage) => Promise<BellResult<null>>;
  // A record already gone counts as deleted.
  deleteKeptPackage: (name: PackageName) => Promise<BellResult<null>>;
};

// One record per package, whichever registry it comes from, since a command has one name.
export type KeptPrograms = {
  // Sorted by package name. Pruning and exporting both need a complete listing.
  loadKeptPackages: (purpose?: 'prune' | 'export') => Promise<BellResult<KeptPackageRecord[]>>;
  // Ends with kept-programs-busy, and never starts the run, while another bell holds the records.
  runExclusively: <T>(run: (changes: KeptPackageChanges) => Promise<BellResult<T>>) => Promise<BellResult<T>>;
};

export const KEPT_PROGRAMS_FOLDER_NAME = 'kept-programs';

const RECORD_FILE_EXTENSION = '.json';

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

  // Null for a package without a record.
  const loadKeptPackage = async (name: PackageName, exporting: boolean): Promise<BellResult<KeptPackage | null>> =>
  {
    const filePath = getRecordFilePath(name);
    const outcome = await loadJsonFile({
      filePath: filePath,
      schema: keptPackageSchema,
      kind: exporting ? 'project' : 'other',
    });

    switch (outcome.kind)
    {
      case 'absent':
        return { success: true, value: null };
      case 'unreadable':
        return {
          success: false,
          error: buildUnreadableFileError({
            filePath: filePath,
            systemCode: outcome.systemCode,
            fileText: 'its record of kept programs',
            remedyText: `Make ${filePath} a file the current user can read`,
          }),
        };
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

  // A dangling record link would read as absent. A prune or an export cannot skip a record.
  const uncertainRecord = (path: string, purpose: 'prune' | 'export'): BellResult<never> =>
  {
    return {
      success: false,
      error: {
        code: 'file-system-failed',
        message: `Cannot tell which programs to keep from ${path}.`,
        fix: purpose === 'prune'
          ? 'Check the kept program records and their command links before pruning again.'
          : 'Check the kept program records before exporting again.',
      },
    };
  };

  const loadKeptPackages: KeptPrograms['loadKeptPackages'] = async (purpose) =>
  {
    if (purpose !== undefined)
    {
      const folder = await loadEntryStats(folderPath);

      if (!folder.success)
      {
        return folder;
      }

      if (folder.value !== null && !folder.value.isDirectory())
      {
        return uncertainRecord(folderPath, purpose);
      }
    }

    const entries = await listFolderEntries(folderPath);

    if (!entries.success)
    {
      return entries;
    }

    if (purpose !== undefined)
    {
      for (const entry of entries.value)
      {
        if (entry.name.endsWith(RECORD_FILE_EXTENSION) && (!entry.isFile() || parseRecordFileName(entry.name) === null))
        {
          return uncertainRecord(join(folderPath, entry.name), purpose);
        }
      }
    }

    const names = entries.value.map((entry) => parseRecordFileName(entry.name)).filter((name) => name !== null);
    const records: KeptPackageRecord[] = [];

    for (const name of names.toSorted(compareCodeUnits))
    {
      const keptPackage = await loadKeptPackage(name, purpose === 'export');

      if (!keptPackage.success)
      {
        records.push({ name: name, keptPackage: keptPackage });
      }
      // Null here means the record went since the listing.
      else if (keptPackage.value !== null)
      {
        records.push({ name: name, keptPackage: { success: true, value: keptPackage.value } });
      }
      else if (purpose !== undefined)
      {
        return uncertainRecord(getRecordFilePath(name), purpose);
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
      return deleteEntry({ action: 'delete the record', path: getRecordFilePath(name) });
    },
  };

  return {
    loadKeptPackages: loadKeptPackages,
    runExclusively: async (run) =>
    {
      const created = await createFolder({ folderPath: folderPath, mode: 0o700 });

      if (!created.success)
      {
        return created;
      }

      return runInClaimedFolder({
        folderPath: folderPath,
        held: {
          code: 'kept-programs-busy',
          holderClause: 'Another bell changes the kept programs',
          rerunText: 'the same command',
        },
        run: () => run(changes),
      });
    },
  };
};
