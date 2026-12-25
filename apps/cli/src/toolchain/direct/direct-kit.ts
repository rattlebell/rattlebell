import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';
import type { DirectStepEndStopped } from '../../resolve/direct/outcome.ts';
import type { DirectRecipe, LogicLibrary } from '../../resolve/direct/recipe.ts';

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { PROOF_KIT_X86_MODEL_PATH } from '@rattlebell/archive/proof-kit-rules';
import { unpackRecordedResult } from '@rattlebell/archive/recorded-result';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import {
  attemptFileSystemCall,
  attemptFileSystemCallTolerating,
  deleteFolderTree,
  getSystemErrorCode,
} from '../../lib/file-system.ts';
import { buildCallTable, parseCallTableLock } from '../../resolve/direct/call-table.ts';
import { buildLibraryCrateStem, directKitPaths, planLibraryCrates } from '../../resolve/direct/plan.ts';
import { runDirectSteps, shortenTimeout } from './run-steps.ts';

const CALL_TABLE_LOCK_PATH = 'logic/linux/table/model.lock';
const RECORDED_RESULTS_PATH = 'build/checked';

// What the proof kit records of each library crate. No step of a project reads the last two, but Bazel builds nothing
// on a library crate without them.
const RECORDED_EXTENSIONS = [
  'contracts',
  'contracts.layouts',
  'contracts.below',
  'contracts.records',
  'theorem',
  'tests.theorem',
  'typing',
];

// Lists the files of a direct kit as they were when it was made.
const LISTING_FILE_NAME = 'files.json';

const buildKitUnusableError = (treeFolderPath: string, fault: string): BellError =>
{
  return {
    code: 'rattle-tree-incomplete',
    message: `bell check could not prepare a direct check from the proof kit ${treeFolderPath}: ${fault}.`,
    fix:
      'Run `bell check` without --experimental-direct, which checks through Bazel, or install the proof kit again with `bell toolchain install --proof-kit`.',
  };
};

const buildKitChangedError = (kitFolderPath: string): BellError =>
{
  return {
    code: 'rattle-tree-incomplete',
    message: `${kitFolderPath}, which bell prepared for direct checks, has changed since.`,
    fix: 'Delete that folder, then run the check again, which prepares it anew.',
  };
};

const listFilesBelow = async (folderPath: string): Promise<string[]> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

  return entries.filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folderPath.length + 1))
    .toSorted(compareCodeUnits);
};

// How many files are read at once, well below the usual limit of 1,024 open files.
const READ_BATCH_SIZE = 64;

// A recorded result ends with the file of its key and the empty blocks tar fills its last record of 10,240 bytes with.
const RECORDED_KEY_TAIL_BYTES = 10_240;

const loadTail = async (path: string, sizeBytes: number): Promise<Buffer> =>
{
  const file = await open(path);

  try
  {
    const lengthBytes = Math.min(sizeBytes, RECORDED_KEY_TAIL_BYTES);
    const { buffer } = await file.read(Buffer.alloc(lengthBytes), 0, lengthBytes, sizeBytes - lengthBytes);

    return buffer;
  }
  finally
  {
    await file.close();
  }
};

// Sums the paths of the recipe, each file by its path and its bytes, and the recorded results by their names, sizes and
// last bytes. Those hold the key Bazel compares; it does not sum the rest of a record either.
export const computeTreeDigest = async (recipe: DirectRecipe, treeFolderPath: string): Promise<string> =>
{
  const hash = createHash('sha256');

  for (const treePath of recipe.treePaths)
  {
    const isFolder = (await stat(join(treeFolderPath, treePath))).isDirectory();
    const filePaths = isFolder
      ? (await listFilesBelow(join(treeFolderPath, treePath))).map((path) => `${treePath}/${path}`)
      : [treePath];

    for (let start = 0; start < filePaths.length; start += READ_BATCH_SIZE)
    {
      const batchPaths = filePaths.slice(start, start + READ_BATCH_SIZE);
      const contents = await Promise.all(batchPaths.map((filePath) => readFile(join(treeFolderPath, filePath))));

      for (const [index, bytes] of contents.entries())
      {
        hash.update(`${batchPaths[index]}\0${bytes.length}\0`).update(bytes);
      }
    }
  }

  for (const path of await listFilesBelow(join(treeFolderPath, RECORDED_RESULTS_PATH)))
  {
    const recordPath = join(treeFolderPath, RECORDED_RESULTS_PATH, path);
    const { size } = await stat(recordPath);

    hash.update(`${RECORDED_RESULTS_PATH}/${path}\0${size}\0`).update(await loadTail(recordPath, size));
  }

  return hash.digest('hex');
};

// The size and the time of each file of a direct kit, which tell a change by accident as Bazel tells one in its outputs.
// They stop nobody who means to forge a kit, who could as well change bell.
const buildListing = async (kitFolderPath: string): Promise<string> =>
{
  const paths = (await listFilesBelow(kitFolderPath)).filter((path) => path !== LISTING_FILE_NAME);
  const lines = await Promise.all(paths.map(async (path) =>
  {
    const stats = await stat(join(kitFolderPath, path));

    return [path, stats.size, stats.mtimeMs];
  }));

  return JSON.stringify(lines);
};

const isKitUnchanged = async (kitFolderPath: string): Promise<boolean> =>
{
  try
  {
    return await readFile(join(kitFolderPath, LISTING_FILE_NAME), 'utf8') === await buildListing(kitFolderPath);
  }
  catch
  {
    return false;
  }
};

// Null, or what is wrong with a record.
const unpackRecordedResults = async (treeFolderPath: string, kitFolderPath: string): Promise<string | null> =>
{
  const recordsFolderPath = join(treeFolderPath, RECORDED_RESULTS_PATH);
  const names = (await readdir(recordsFolderPath)).filter((name) => name.endsWith('.tar')).toSorted(compareCodeUnits);

  for (const name of names)
  {
    const isWhole = await unpackRecordedResult({
      archivePath: join(recordsFolderPath, name),
      key: name.slice(0, -'.tar'.length),
      folderPath: kitFolderPath,
    });

    if (!isWhole)
    {
      return `its record ${name} is damaged`;
    }
  }

  return null;
};

const writeCallTable = async (treeFolderPath: string, kitFolderPath: string): Promise<string | null> =>
{
  const lock = parseCallTableLock(await readFile(join(treeFolderPath, CALL_TABLE_LOCK_PATH), 'utf8'));

  if (lock === null)
  {
    return `${CALL_TABLE_LOCK_PATH} has a line bell cannot read`;
  }

  const modelTexts = new Map<string, string>();

  for (const line of lock)
  {
    modelTexts.set(line.path, await readFile(join(treeFolderPath, PROOF_KIT_X86_MODEL_PATH, line.path), 'utf8'));
  }

  const files = buildCallTable({
    lock: lock,
    modelTexts: modelTexts,
    computeSha256Hex: (text) => createHash('sha256').update(text).digest('hex'),
  });

  if (files === null)
  {
    return `its model of x86 differs from ${CALL_TABLE_LOCK_PATH}`;
  }

  for (const file of files)
  {
    const path = join(kitFolderPath, directKitPaths.callTable, file.path);

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.text);
  }

  return null;
};

// One line per library: its name, the hash of its files, and their paths. The compiler compares the hashes with those it
// was built with, so a list that is wrong ends every step.
const buildLogicHashLine = async (library: LogicLibrary, folderPath: string): Promise<string> =>
{
  const paths = (await listFilesBelow(folderPath)).filter((path) => path.endsWith('.antt'));
  const contents: Buffer[] = [];

  for (const path of paths)
  {
    contents.push(await readFile(join(folderPath, path)), Buffer.of(0));
  }

  const all = Buffer.concat(contents);
  const length = Buffer.alloc(8);

  length.writeBigUInt64LE(BigInt(all.length));

  return `${library.name} ${createHash('sha256').update(length).update(all).digest('hex')} ${paths.join(' ')}\n`;
};

const writeLogicHashes = async (
  recipe: DirectRecipe,
  treeFolderPath: string,
  kitFolderPath: string,
): Promise<void> =>
{
  const lines = new Map<string, string>();

  for (const library of recipe.linuxLogic)
  {
    const folderPath = library.sourceFolderPath === null
      ? join(kitFolderPath, directKitPaths.callTable)
      : join(treeFolderPath, library.sourceFolderPath);

    lines.set(library.name, await buildLogicHashLine(library, folderPath));
  }

  const buildText = (libraries: LogicLibrary[]): string =>
  {
    return libraries.map((library) => lines.get(library.name) ?? '').join('');
  };

  await writeFile(join(kitFolderPath, directKitPaths.logicHashes), buildText(recipe.logic));
  await writeFile(join(kitFolderPath, directKitPaths.linuxLogicHashes), buildText(recipe.linuxLogic));
};

// What is wrong with the proof kit, or what stopped the preparation, which says nothing about the proof kit.
type KitFault = string | DirectStepEndStopped;

const compileLibraryCrates = async (
  recipe: DirectRecipe,
  treeFolderPath: string,
  kitFolderPath: string,
  timeout: ChildProcessTimeout | null,
): Promise<KitFault | null> =>
{
  const steps = planLibraryCrates({ recipe: recipe, treeFolderPath: treeFolderPath, kitFolderPath: kitFolderPath });
  const ends = await runDirectSteps({
    steps: steps,
    compilerPath: join(treeFolderPath, TOOLCHAIN_COMPILER_PATH),
    workspaceFolderPath: kitFolderPath,
    timeout: timeout,
    report: () =>
    {
      // What the compiler says of the library concerns no package.
    },
  });
  const stopped = [...ends.values()].find((end) => end.kind === 'stopped');

  if (stopped !== undefined)
  {
    return stopped;
  }

  const failed = steps.find((step) => ends.get(step.id)?.kind !== 'succeeded');

  return failed === undefined ? null : `the step ${failed.id} of its library did not succeed`;
};

const findMissingRecord = async (recipe: DirectRecipe, kitFolderPath: string): Promise<string | null> =>
{
  const recordPaths = recipe.libraryCrates.flatMap((libraryCrate) =>
  {
    return RECORDED_EXTENSIONS.map((extension) =>
    {
      return `${buildLibraryCrateStem(kitFolderPath, libraryCrate.name)}.${extension}`;
    });
  });
  const folderPaths = [directKitPaths.checkedLogic, directKitPaths.checkedLinuxLogic].map((path) =>
  {
    return join(kitFolderPath, path);
  });

  for (const path of [...recordPaths, ...folderPaths])
  {
    try
    {
      await stat(path);
    }
    catch
    {
      return `it records no ${path.slice(kitFolderPath.length + 1)}`;
    }
  }

  return null;
};

const makeReadOnly = async (folderPath: string): Promise<void> =>
{
  const entries = await readdir(folderPath, { recursive: true, withFileTypes: true });

  for (const entry of entries)
  {
    await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o555 : 0o444);
  }
};

// Another check may have put the same kit there meanwhile, which serves as well.
const placeKit = async (workFolderPath: string, kitFolderPath: string): Promise<void> =>
{
  try
  {
    await rename(workFolderPath, kitFolderPath);
  }
  catch (e)
  {
    if (!['EEXIST', 'ENOTEMPTY'].includes(getSystemErrorCode(e)))
    {
      throw e;
    }
  }
};

const fillKit = async (
  recipe: DirectRecipe,
  treeFolderPath: string,
  kitFolderPath: string,
  timeout: ChildProcessTimeout | null,
  startedMs: number,
): Promise<KitFault | null> =>
{
  const recordFault = await unpackRecordedResults(treeFolderPath, kitFolderPath)
    ?? await findMissingRecord(recipe, kitFolderPath)
    ?? await writeCallTable(treeFolderPath, kitFolderPath);

  if (recordFault !== null)
  {
    return recordFault;
  }

  await writeLogicHashes(recipe, treeFolderPath, kitFolderPath);

  const compileFault = await compileLibraryCrates(
    recipe,
    treeFolderPath,
    kitFolderPath,
    shortenTimeout(timeout, startedMs),
  );

  if (compileFault === null)
  {
    await writeFile(join(kitFolderPath, LISTING_FILE_NAME), await buildListing(kitFolderPath));
    await makeReadOnly(kitFolderPath);
  }

  return compileFault;
};

// Where the kit stands, or what stopped its preparation.
type LoadedDirectKit =
  | { kind: 'ready'; folderPath: string; }
  | DirectStepEndStopped;

// The folder with what the direct route reads beside the proof kit: its recorded results, unpacked, and the library,
// compiled. The first check with a proof kit makes it; the folder appears whole or not at all, and a proof kit built
// again gets one of its own.
export const loadDirectKit = async (params: {
  recipe: DirectRecipe;
  // The proof kit of the store. No other tree will do: nothing ties the records of a checkout to its sources here.
  treeFolderPath: string;
  proofKitIntegrity: Integrity;
  // Where the kit of this toolchain goes, one folder per proof kit.
  kitsFolderPath: string;
  timeout: ChildProcessTimeout | null;
  reportPreparation: () => void;
}): Promise<BellResult<LoadedDirectKit>> =>
{
  const startedMs = performance.now();
  const kitFolderPath = join(params.kitsFolderPath, integrityToHexDigest(params.proofKitIntegrity));
  const treeDigest = await attemptFileSystemCall({
    action: 'read',
    path: params.treeFolderPath,
    call: () => computeTreeDigest(params.recipe, params.treeFolderPath),
  });

  if (!treeDigest.success)
  {
    return treeDigest;
  }

  if (treeDigest.value !== params.recipe.treeSha256)
  {
    return {
      success: false,
      error: buildKitUnusableError(params.treeFolderPath, 'its files are not those this bell knows'),
    };
  }

  const existing = await attemptFileSystemCallTolerating({
    action: 'read',
    path: kitFolderPath,
    toleratedSystemCodes: ['ENOENT'],
    call: () => stat(kitFolderPath),
  });

  if (!existing.success)
  {
    return existing;
  }

  if (existing.value !== null)
  {
    return await isKitUnchanged(kitFolderPath)
      ? { success: true, value: { kind: 'ready', folderPath: kitFolderPath } }
      : { success: false, error: buildKitChangedError(kitFolderPath) };
  }

  params.reportPreparation();

  const prepared = await attemptFileSystemCall({
    action: 'prepare the direct check in',
    path: params.kitsFolderPath,
    call: async () =>
    {
      await mkdir(params.kitsFolderPath, { recursive: true });

      const workFolderPath = await mkdtemp(join(params.kitsFolderPath, '.prepare-'));

      try
      {
        const fault = await fillKit(params.recipe, params.treeFolderPath, workFolderPath, params.timeout, startedMs);

        if (fault === null)
        {
          await placeKit(workFolderPath, kitFolderPath);
        }

        return fault;
      }
      finally
      {
        await deleteFolderTree(workFolderPath);
      }
    },
  });

  if (!prepared.success)
  {
    return prepared;
  }

  const fault = prepared.value;

  if (typeof fault === 'string')
  {
    return { success: false, error: buildKitUnusableError(params.treeFolderPath, fault) };
  }

  return { success: true, value: fault ?? { kind: 'ready', folderPath: kitFolderPath } };
};
