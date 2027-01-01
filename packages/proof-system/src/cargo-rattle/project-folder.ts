import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { CrateName, PackageName } from '@rattlebell/contract/names';
import type { Integrity, SizedIntegrity } from '@rattlebell/contract/versions';

import type { BuiltCrate, ProofCrate } from '../proof-system.ts';
import type { SourcePathPredicate } from '../source-folders.ts';
import type { TakeOrders } from './built-crates.ts';
import type { ToolFolders } from './tool-places.ts';
import type { ToolCrate, ToolProject } from './tool-project.ts';

import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createArchiveDecompressor } from '@rattlebell/archive/decompress';
import { computeIntegrity, computeJsonIntegrity } from '@rattlebell/archive/integrity';
import { spoolVerifiedFile } from '@rattlebell/archive/served-file';
import { buildPackedArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { collectEachResultConcurrently } from '@rattlebell/contract/errors';
import { attemptSystemCall, tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { copyPackageFiles, findSourceFolderFilePaths } from '../package/sources.ts';
import { findTestFolderFilePaths } from '../package/tests.ts';
import { buildBuiltCrateError, findBuiltFolderFault, TAKE_ORDERS_FILE_NAME } from './built-crates.ts';
import { getRecipePath } from './proof-kit.ts';
import { PROOF_RECORD_PATH } from './proof-record.ts';
import { isProofSourcePath, listSourceCrates } from './tool-project.ts';

// Answers the paths of the copied files within the folder of the crate. An error of the file system is thrown as it is.
export const copyCrateSources = async (params: {
  crate: Pick<ProofCrate, 'folderPath' | 'rootFilePath'>;
  crateFolderPath: string;
  isSourcePath: SourcePathPredicate;
}): Promise<string[]> =>
{
  const filePaths = await findSourceFolderFilePaths(params.crate.folderPath);
  const sourcePaths = filePaths.filter((filePath) => params.isSourcePath(params.crate, filePath));

  await mkdir(params.crateFolderPath, { recursive: true });
  await copyPackageFiles({
    fromFolderPath: params.crate.folderPath,
    toFolderPath: params.crateFolderPath,
    filePaths: sourcePaths,
  });

  return sourcePaths;
};

type WorkFolderWrite<TWritten> = {
  folders: ToolFolders;
  // What is written, such as `the project`.
  subject: string;
  // Such as missing permissions, for a person who looks for the cause of an error.
  likelyCauses: string;
  // An error of the file system is thrown as it is.
  write: () => Promise<TWritten>;
};

const attemptWorkFolderWrite = async <TWritten>(params: WorkFolderWrite<TWritten>): Promise<BellResult<TWritten>> =>
{
  const written = await attemptSystemCall(params.write);

  if (written.success)
  {
    return written;
  }

  const systemCode = written.error.code;

  return {
    success: false,
    error: {
      code: 'file-system-failed',
      message:
        `rattlebell could not prepare ${params.subject} in ${params.folders.workFolderPath}: the file system answered ${systemCode}.`,
      fix:
        `Find why the file system answered ${systemCode}, such as ${params.likelyCauses}. Fix that cause, then run the same command again.`,
    },
  };
};

// Empties the folder of the project of what an earlier run left, makes the folders a program of the toolchain needs, and
// has the project written.
export const writeProjectAnew = async <TWritten>(
  params: WorkFolderWrite<TWritten>,
): Promise<BellResult<TWritten>> =>
{
  return attemptWorkFolderWrite({
    ...params,
    write: async () =>
    {
      await rm(params.folders.projectFolderPath, { recursive: true, force: true });

      const neededFolderPaths = [
        params.folders.projectFolderPath,
        params.folders.homeFolderPath,
        params.folders.temporaryFolderPath,
      ];

      for (const folderPath of neededFolderPaths)
      {
        await mkdir(folderPath, { recursive: true });
      }

      return params.write();
    },
  });
};

// A source a proof reads.
type ProofInputFile = {
  crateName: CrateName;
  // Relative to the folder of the crate.
  path: string;
  integrity: Integrity;
};

// Of the copy alone, so an edit of the package meanwhile never counts.
const loadProofInputFiles = async (params: {
  crate: Pick<ToolCrate, 'name' | 'rootFilePath'>;
  crateFolderPath: string;
  copiedPaths: string[];
}): Promise<ProofInputFile[]> =>
{
  const inputFiles: ProofInputFile[] = [];

  for (const path of params.copiedPaths.filter((copiedPath) => isProofSourcePath(params.crate, copiedPath)))
  {
    const content = await readFile(join(params.crateFolderPath, path));

    inputFiles.push({ crateName: params.crate.name, path: path, integrity: computeIntegrity(content) });
  }

  return inputFiles;
};

// What a proof rests on beside the sources.
type ProofBasis = {
  // null only for a local build on a Mac. No proof or test takes the digest of such a build.
  compilerIntegrity: Integrity | null;
  proofSystem: ProofSystemIdentity;
};

// The same for each layout of one project, so it names no folder of the tool and no generated program.
const computeProofInputDigest = (
  toolProject: ToolProject,
  inputFiles: ProofInputFile[],
  basis: ProofBasis,
): Integrity =>
{
  const packageEntries = toolProject.packages
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((entry) => [entry.name, entry.version, entry.unprovedModules, entry.axioms]);
  const crateEntries = listSourceCrates(toolProject)
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((crate) =>
    {
      return [
        crate.name,
        crate.package.name,
        crate.kind,
        crate.sourceFolderPath,
        crate.rootFilePath,
        crate.dependencyNames,
      ];
    });
  const fileEntries = inputFiles
    .toSorted((left, right) =>
    {
      return compareCodeUnits(left.crateName, right.crateName) || compareCodeUnits(left.path, right.path);
    })
    .map((file) => [file.crateName, file.path, file.integrity]);

  return computeJsonIntegrity({
    proofSystem: [basis.proofSystem.name, basis.proofSystem.methodVersion],
    compilerIntegrity: basis.compilerIntegrity,
    rootName: toolProject.rootPackage.name,
    packages: packageEntries,
    crates: crateEntries,
    packageFaults: toolProject.packageErrors.map((error) => [error.crateName, error.message]),
    files: fileEntries,
  });
};

export type WrittenProject = {
  // The packages that hold no regular file at the path of their root.
  rootlessPackageNames: PackageName[];
  // As the one of ProofOutcome.
  proofInputDigest: Integrity;
};

// Writes the project in place of the one an earlier run left, and removes the record of its proof and the built crates it
// was handed, so nothing of that run can answer for this one.
export const writeToolProject = async (params: {
  toolProject: ToolProject;
  folders: ToolFolders;
  basis: ProofBasis;
}): Promise<BellResult<WrittenProject>> =>
{
  return writeProjectAnew({
    folders: params.folders,
    subject: 'the project',
    likelyCauses:
      `missing permissions or a full disk at ${params.folders.workFolderPath}, or a source file of a package that cannot be read`,
    write: async () =>
    {
      await rm(join(params.folders.targetFolderPath, PROOF_RECORD_PATH), { force: true });
      await rm(params.folders.builtCratesFolderPath, { recursive: true, force: true });

      for (const file of params.toolProject.generatedFiles)
      {
        const filePath = join(params.folders.projectFolderPath, file.relativePath);

        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, file.text);
      }

      const rootlessPackageNames: PackageName[] = [];
      const inputFiles: ProofInputFile[] = [];

      for (const crate of listSourceCrates(params.toolProject))
      {
        const crateFolderPath = join(params.folders.projectFolderPath, crate.toolFolderPath);
        const copiedPaths = await copyCrateSources({
          crate: {
            folderPath: join(crate.package.folderPath, crate.sourceFolderPath),
            rootFilePath: crate.rootFilePath,
          },
          crateFolderPath: crateFolderPath,
          isSourcePath: params.toolProject.isSourcePath,
        });

        inputFiles.push(
          ...await loadProofInputFiles({ crate: crate, crateFolderPath: crateFolderPath, copiedPaths: copiedPaths }),
        );

        // A crate below bins/ or crates/ without its root file is a fault of that folder already.
        if (crate.role.kind === 'main' && !copiedPaths.includes(crate.rootFilePath))
        {
          rootlessPackageNames.push(crate.package.name);
        }
      }

      if (params.toolProject.testFiles !== null)
      {
        const packageFolderPath = params.toolProject.rootPackage.folderPath;

        await copyPackageFiles({
          fromFolderPath: packageFolderPath,
          toFolderPath: params.folders.projectFolderPath,
          filePaths: await findTestFolderFilePaths(packageFolderPath),
        });
      }

      return {
        rootlessPackageNames: rootlessPackageNames,
        proofInputDigest: computeProofInputDigest(params.toolProject, inputFiles, params.basis),
      };
    },
  });
};

const buildReadError = (params: {
  subject: string;
  path: string;
  systemCode: string;
}): BellError =>
{
  return {
    code: 'file-system-failed',
    message:
      `rattlebell could not read ${params.subject} ${params.path}: the file system answered ${params.systemCode}.`,
    // Without the path, which the author of a package may have chosen.
    fix:
      `Find why the file system answered ${params.systemCode} for the path the message names, such as missing permissions. Fix that cause, then run the same command again.`,
  };
};

export const attemptRead = async <T>(params: {
  // What the path holds, such as `the proof kit`.
  subject: string;
  path: string;
  read: () => Promise<T>;
}): Promise<BellResult<T>> =>
{
  const outcome = await attemptSystemCall(params.read);

  return outcome.success
    ? outcome
    : {
      success: false,
      error: buildReadError({ subject: params.subject, path: params.path, systemCode: outcome.error.code }),
    };
};

// Answers null where the file system answers one of the tolerated codes, such as ENOENT for a missing file.
export const attemptReadTolerating = async <T>(params: {
  subject: string;
  path: string;
  toleratedSystemCodes: string[];
  read: () => Promise<T>;
}): Promise<BellResult<T | null>> =>
{
  return attemptRead({
    subject: params.subject,
    path: params.path,
    read: () => tolerateSystemCodes(params.toleratedSystemCodes, params.read),
  });
};

const attemptBuiltCratesWrite = async (
  folders: ToolFolders,
  write: () => Promise<void>,
): Promise<BellResult<null>> =>
{
  return attemptWorkFolderWrite({
    folders: folders,
    subject: 'the built crates',
    likelyCauses: `missing permissions or a full disk at ${folders.workFolderPath}`,
    write: async () =>
    {
      await write();

      return null;
    },
  });
};

// Fails with the code integrity-mismatch where the file unpacks to other bytes or to more of them, and with another one
// where it cannot be read or unpacked.
const unpackVerifiedFile = async (params: {
  packedFilePath: string;
  // A path where no file stands yet.
  filePath: string;
  expected: SizedIntegrity;
  fileText: string;
}): Promise<BellResult<null>> =>
{
  const source = createReadStream(params.packedFilePath);
  const decompressor = createArchiveDecompressor('zstd');

  // pipe forwards no error, and a decompressor whose source failed would wait for its end for ever.
  source.on('error', (error) =>
  {
    decompressor.destroy(error);
  });

  try
  {
    return await spoolVerifiedFile({
      stream: source.pipe(decompressor),
      filePath: params.filePath,
      expectedIntegrity: params.expected.integrity,
      expectedSizeBytes: params.expected.sizeBytes,
      fileText: params.fileText,
    });
  }
  finally
  {
    // The source first, so nothing writes into the destroyed decompressor.
    source.destroy();
    decompressor.destroy();
  }
};

const unpackBuiltCrate = async (builtCrate: BuiltCrate, folders: ToolFolders): Promise<BellResult<null>> =>
{
  const entries = await attemptRead({
    subject: `the folder of the built crate ${builtCrate.name}`,
    path: builtCrate.folderPath,
    read: () => readdir(builtCrate.folderPath, { withFileTypes: true }),
  });

  if (!entries.success)
  {
    return entries;
  }

  const folderFault = findBuiltFolderFault(builtCrate, entries.value);

  if (folderFault !== null)
  {
    return { success: false, error: buildBuiltCrateError(folderFault) };
  }

  const unpackedFolderPath = join(folders.builtCratesFolderPath, builtCrate.name);
  const made = await attemptBuiltCratesWrite(folders, async () =>
  {
    await mkdir(unpackedFolderPath, { recursive: true });
  });

  if (!made.success)
  {
    return made;
  }

  for (const [fileName, file] of Object.entries(builtCrate.files))
  {
    const unpacked = await unpackVerifiedFile({
      packedFilePath: join(builtCrate.folderPath, buildPackedArtifactFileName(fileName)),
      filePath: join(unpackedFolderPath, fileName),
      expected: file,
      fileText: `the file ${fileName} of the built crate ${builtCrate.name}`,
    });

    if (!unpacked.success)
    {
      return unpacked;
    }
  }

  return { success: true, value: null };
};

const BUILT_CRATE_UNPACK_CONCURRENCY = 4;

// Unpacks the verified files of each built crate into the work folder, with the orders beside them. The tool moves the
// unpacked ones, so no run changes the files another one is handed too.
export const writeBuiltCrates = async (params: {
  builtCrates: BuiltCrate[];
  orders: TakeOrders;
  folders: ToolFolders;
}): Promise<BellResult<null>> =>
{
  const unpacked = await collectEachResultConcurrently({
    items: params.builtCrates,
    concurrency: BUILT_CRATE_UNPACK_CONCURRENCY,
    loadResult: (builtCrate) => unpackBuiltCrate(builtCrate, params.folders),
  });

  if (!unpacked.success)
  {
    return unpacked;
  }

  return attemptBuiltCratesWrite(params.folders, async () =>
  {
    await writeFile(join(params.folders.builtCratesFolderPath, TAKE_ORDERS_FILE_NAME), JSON.stringify(params.orders));
  });
};

// The text of each file by its path, as the tool names it, relative to the folder of the project. It reads the copies the
// tool read, so the text is the one the places of the tool count in.
export const loadSourceTexts = async (
  folders: ToolFolders,
  toolFilePaths: string[],
): Promise<BellResult<Map<string, string>>> =>
{
  const sourceTexts = new Map<string, string>();

  for (const toolFilePath of toolFilePaths)
  {
    const filePath = join(folders.projectFolderPath, toolFilePath);
    const sourceText = await attemptRead({
      subject: 'the source file',
      path: filePath,
      read: () => readFile(filePath, 'utf8'),
    });

    if (!sourceText.success)
    {
      return sourceText;
    }

    sourceTexts.set(toolFilePath, sourceText.value);
  }

  return { success: true, value: sourceTexts };
};

// The text of a file the tool or its proof kit may hold; null where there is none.
export const loadToolText = async (params: {
  subject: string;
  path: string;
}): Promise<BellResult<string | null>> =>
{
  return attemptReadTolerating({
    subject: params.subject,
    path: params.path,
    toleratedSystemCodes: ['ENOENT'],
    read: () => readFile(params.path, 'utf8'),
  });
};

// null for a toolchain without a proof kit, or with one that holds no recipe.
export const loadRecipeText = async (proofKitPath: string): Promise<BellResult<string | null>> =>
{
  return loadToolText({ subject: 'the recipe of the proof kit', path: getRecipePath(proofKitPath, join) });
};
