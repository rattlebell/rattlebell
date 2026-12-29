import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { CrateName, PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ProofCrate } from '../proof-system.ts';
import type { SourcePathPredicate } from '../source-folders.ts';
import type { ToolCrate, ToolProject } from './tool-project.ts';

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { findSourceLanguage } from '@rattlebell/contract/source-language';
import { attemptSystemCall, tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { loadFolderEntries } from '../package/entries.ts';
import { copyPackageFiles, findFolderFilePaths, findSourceFolderFilePaths } from '../package/sources.ts';
import { TESTS_FOLDER_NAME } from '../package/tests.ts';
import { SAME_FOLDER_PATH } from '../proof-project.ts';
import { crateRootFileNames, getFileName } from '../source-folders.ts';
import { getRecipePath } from './proof-kit.ts';
import { PROOF_RECORD_PATH } from './proof-record.ts';
import { isProofSourcePath } from './tool-project.ts';

// The folders below the work folder of a run. The tool writes to no other place.
export type ToolFolders = {
  workFolderPath: string;
  projectFolderPath: string;
  targetFolderPath: string;
  // Where the tool keeps its cache and its seal of the proof kit, which make a later run faster.
  homeFolderPath: string;
  temporaryFolderPath: string;
};

export const getToolFolders = (workFolderPath: string): ToolFolders =>
{
  return {
    workFolderPath: workFolderPath,
    projectFolderPath: join(workFolderPath, 'project'),
    targetFolderPath: join(workFolderPath, 'target'),
    homeFolderPath: join(workFolderPath, 'home'),
    temporaryFolderPath: join(workFolderPath, 'temporary'),
  };
};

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

// Whether the tool runs a file of tests/ as a test program, by its path relative to the package.
const isTestProgramPath = (filePath: string): boolean =>
{
  const folderPath = posix.dirname(filePath);

  if (folderPath === TESTS_FOLDER_NAME)
  {
    return findSourceLanguage(filePath) === 'rattle';
  }

  return posix.dirname(folderPath) === TESTS_FOLDER_NAME
    && crateRootFileNames.program.includes(getFileName(filePath));
};

// The files of tests/, since a test can read any of them. A folder whose name starts with a dot is left out at any depth,
// and so is a file the tool would run though loadPackageTestFiles names it nowhere: one with such a name directly below
// tests/, and a test program of a nested package.
const findTestFolderFilePaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const filePaths = await findFolderFilePaths(packageFolderPath, [TESTS_FOLDER_NAME]);
  const entries = await loadFolderEntries(packageFolderPath, TESTS_FOLDER_NAME);
  const nestedPackages = entries.filter((entry) => entry.kind === 'nested-package');

  return filePaths.filter((filePath) =>
  {
    const isOfNestedPackage = nestedPackages.some((nestedPackage) => filePath.startsWith(`${nestedPackage.path}/`));

    return !filePath.startsWith(`${TESTS_FOLDER_NAME}/.`) && !(isOfNestedPackage && isTestProgramPath(filePath));
  });
};

// Empties the folder of the project of what an earlier run left, makes the folders a program of the toolchain needs, and
// has the project written, where an error of the file system is thrown as it is.
export const writeProjectAnew = async <TWritten>(params: {
  folders: ToolFolders;
  // What is written, such as `the project`.
  subject: string;
  // Such as missing permissions, for a person who looks for the cause of an error.
  likelyCauses: string;
  write: () => Promise<TWritten>;
}): Promise<BellResult<TWritten>> =>
{
  const written = await attemptSystemCall(async () =>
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
  });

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
  compilerIntegrity: Integrity;
  proofSystem: ProofSystemIdentity;
};

// The same for each layout of one project, so it names no folder of the tool and no generated program. Each entry of the
// text is JSON, so no two inputs share one.
const computeProofInputDigest = (
  toolProject: ToolProject,
  inputFiles: ProofInputFile[],
  basis: ProofBasis,
): Integrity =>
{
  const packageEntries = toolProject.packages
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((entry) => [entry.name, entry.version, entry.unprovedModules, entry.axioms]);
  const crateEntries = toolProject.crates
    .filter((crate) => crate.kind !== 'generated-program')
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
  const inputText = JSON.stringify({
    proofSystem: [basis.proofSystem.name, basis.proofSystem.methodVersion],
    compilerIntegrity: basis.compilerIntegrity,
    rootName: toolProject.rootPackage.name,
    packages: packageEntries,
    crates: crateEntries,
    packageFaults: toolProject.packageErrors.map((error) => [error.crateName, error.message]),
    files: fileEntries,
  });

  return computeIntegrity(new TextEncoder().encode(inputText));
};

export type WrittenProject = {
  // The packages that hold no regular file at the path of their root.
  rootlessCrateNames: PackageName[];
  // As the one of ProofOutcome.
  proofInputDigest: Integrity;
};

// Writes the project in place of the one an earlier run left, and removes the record of its proof, so nothing of that
// run can answer for this one.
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

      for (const file of params.toolProject.generatedFiles)
      {
        const filePath = join(params.folders.projectFolderPath, file.relativePath);

        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, file.text);
      }

      const rootlessCrateNames: PackageName[] = [];
      const inputFiles: ProofInputFile[] = [];

      for (const crate of params.toolProject.crates.filter((entry) => entry.kind !== 'generated-program'))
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
        if (crate.sourceFolderPath === SAME_FOLDER_PATH && !copiedPaths.includes(crate.rootFilePath))
        {
          rootlessCrateNames.push(crate.package.name);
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
        rootlessCrateNames: rootlessCrateNames,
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
    fix:
      `Find why the file system answered ${params.systemCode} for ${params.path}, such as missing permissions. Fix that cause, then run the same command again.`,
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
  return loadToolText({ subject: 'the recipe of the proof kit', path: getRecipePath(proofKitPath) });
};
