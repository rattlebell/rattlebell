import type { Readable } from 'node:stream';

import { chmod, constants, open, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import type { CheckedProgram } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProgramName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import { buildStreamIntegrityHasher } from '@rattlebell/archive/integrity';
import { spoolVerifiedFile } from '@rattlebell/archive/served-file';
import { integrityToHexDigest, sha256HexDigestExpression } from '@rattlebell/contract/versions';

import {
  attemptFileSystemCall,
  createFolder,
  loadEntryStats,
  loadFreeDiskBytes,
  validateFreeDiskBytes,
} from './file-system.ts';
import { runInClaimedFolder } from './folder-claim.ts';
import { runInNewWorkFolder } from './work-folder.ts';

type ProgramKey = Pick<CheckedProgram, 'name' | 'integrity'>;

type ProgramAddition = {
  program: ProgramKey;
  sizeBytes: number;
  // Consumed whatever the add answers: a stream it does not read, it destroys.
  content: Readable;
};

// The programs of published versions on this machine. A file stands here only whole and under its SHA-256.
export type ProgramStore = {
  rootFolderPath: string;
  // A prune needs the store to itself. Runs of bell x can share it through lookup, placement and execution.
  runWithPrograms: <T>(use: 'run' | 'prune', run: () => Promise<BellResult<T>>) => Promise<BellResult<T>>;
  // The path of the file, hashed anew at each call; null where the store holds none; integrity-mismatch for a changed
  // file.
  loadProgram: (program: ProgramKey) => Promise<BellResult<string | null>>;
  // The path of the file, which appears executable and whole, or not at all.
  addProgram: (addition: ProgramAddition) => Promise<BellResult<string>>;
  // Whether the path is the place of a program of this name, under any SHA-256 and also while the store holds no such
  // file. It compares texts and follows no link.
  isProgramFilePath: (path: string, name: ProgramName) => boolean;
};

export const PROGRAMS_FOLDER_NAME = 'programs';

const WORK_FOLDER_PREFIX = '.program-';

const PROGRAM_FILE_MODE = 0o555;

const buildChangedProgramError = (filePath: string, fault: string): BellError =>
{
  return {
    code: 'integrity-mismatch',
    message: `${filePath} is not the program rattlebell stored there: ${fault}.`,
    fix: `Delete ${filePath}, then run the same command again.`,
  };
};

// Refuses to open a link that took the place of the file since the caller looked.
const loadFileIntegrity = async (filePath: string): Promise<BellResult<Integrity>> =>
{
  return attemptFileSystemCall({
    action: 'read the program',
    path: filePath,
    call: async () =>
    {
      const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);

      try
      {
        const hasher = buildStreamIntegrityHasher();

        // A read stream without an encoding yields Buffers, which its type does not say.
        for await (const chunk of file.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>)
        {
          hasher.update(chunk);
        }

        return hasher.finish().integrity;
      }
      finally
      {
        await file.close();
      }
    },
  });
};

const loadVerifiedProgram = async (filePath: string, integrity: Integrity): Promise<BellResult<string | null>> =>
{
  const stats = await loadEntryStats(filePath);

  if (!stats.success)
  {
    return stats;
  }

  if (stats.value === null)
  {
    return { success: true, value: null };
  }

  if (!stats.value.isFile())
  {
    return { success: false, error: buildChangedProgramError(filePath, 'it is no regular file') };
  }

  const actualIntegrity = await loadFileIntegrity(filePath);

  if (!actualIntegrity.success)
  {
    return actualIntegrity;
  }

  if (actualIntegrity.value !== integrity)
  {
    return {
      success: false,
      error: buildChangedProgramError(
        filePath,
        `it has the integrity ${actualIntegrity.value}, but ${integrity} was expected`,
      ),
    };
  }

  return { success: true, value: filePath };
};

const placeProgram = async (workFilePath: string, filePath: string): Promise<BellResult<string>> =>
{
  const created = await createFolder({ folderPath: dirname(filePath) });

  if (!created.success)
  {
    return created;
  }

  return attemptFileSystemCall({
    action: `move the program ${workFilePath} to`,
    path: filePath,
    call: async () =>
    {
      await chmod(workFilePath, PROGRAM_FILE_MODE);
      // Replaces the file of a bell that added the same program meanwhile, which holds the same bytes.
      await rename(workFilePath, filePath);

      return filePath;
    },
  });
};

const spoolAndPlaceProgram = async (params: {
  addition: ProgramAddition;
  rootFolderPath: string;
  workFolderPath: string;
  filePath: string;
}): Promise<BellResult<string>> =>
{
  const { program, sizeBytes, content } = params.addition;
  const fileText = `the program ${program.name}`;
  const spaceRefusal = await validateFreeDiskBytes({
    loadFreeDiskBytes: loadFreeDiskBytes,
    folderPath: params.rootFolderPath,
    neededBytes: sizeBytes,
    contentLabel: fileText,
  });

  if (spaceRefusal !== null)
  {
    return { success: false, error: spaceRefusal };
  }

  const workFilePath = join(params.workFolderPath, 'program');
  const spooled = await spoolVerifiedFile({
    stream: content,
    filePath: workFilePath,
    expectedIntegrity: program.integrity,
    expectedSizeBytes: sizeBytes,
    fileText: fileText,
  });

  if (!spooled.success)
  {
    return spooled;
  }

  const placed = await placeProgram(workFilePath, params.filePath);

  if (placed.success)
  {
    return placed;
  }

  // Windows renames onto no file without the write right, such as the one a bell added meanwhile.
  const stored = await loadVerifiedProgram(params.filePath, program.integrity);

  return stored.success && stored.value !== null ? { success: true, value: stored.value } : placed;
};

export const createProgramStore = (rootFolderPath: string): ProgramStore =>
{
  const buildFilePath = (hexDigest: string, name: ProgramName): string =>
  {
    return join(rootFolderPath, hexDigest, name);
  };

  const getFilePath = (program: ProgramKey): string =>
  {
    return buildFilePath(integrityToHexDigest(program.integrity), program.name);
  };

  return {
    rootFolderPath: rootFolderPath,
    runWithPrograms: async (use, run) =>
    {
      const parent = await createFolder({ folderPath: dirname(rootFolderPath) });

      if (!parent.success)
      {
        return parent;
      }

      return runInClaimedFolder({
        folderPath: rootFolderPath,
        shared: use === 'run',
        held: {
          code: 'kept-programs-busy',
          holderClause: 'Another bell uses the program store',
          rerunText: 'the same command',
        },
        run: run,
      });
    },
    isProgramFilePath: (path, name) =>
    {
      const hexDigest = basename(dirname(path));

      return sha256HexDigestExpression.test(hexDigest) && path === buildFilePath(hexDigest, name);
    },
    loadProgram: (program) => loadVerifiedProgram(getFilePath(program), program.integrity),
    addProgram: async (addition) =>
    {
      const filePath = getFilePath(addition.program);

      try
      {
        const stored = await loadVerifiedProgram(filePath, addition.program.integrity);

        if (!stored.success)
        {
          return stored;
        }

        if (stored.value !== null)
        {
          return { success: true, value: stored.value };
        }

        return await runInNewWorkFolder({
          parentFolderPath: rootFolderPath,
          prefix: WORK_FOLDER_PREFIX,
          run: (workFolderPath) =>
          {
            return spoolAndPlaceProgram({
              addition: addition,
              rootFolderPath: rootFolderPath,
              workFolderPath: workFolderPath,
              filePath: filePath,
            });
          },
        });
      }
      finally
      {
        // A no-op once the content was read; frees the source of a stream the add never read.
        addition.content.destroy();
      }
    },
  };
};
