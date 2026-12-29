import type { ProofSystemIdentity } from '@rattlebell/contract/checks';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ProofCrate } from '../proof-system.ts';
import type { SourcePathPredicate, ToolProject } from './tool-project.ts';

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { attemptSystemCall, tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { findFolderFilePaths, findSourceFolderFilePaths } from '../package-sources.ts';
import { TESTS_FOLDER_NAME } from '../package-tests.ts';
import { getRecipePath } from './proof-kit.ts';
import { PROOF_RECORD_PATH } from './proof-record.ts';
import { getCrateFolderPath, isProofSourcePath } from './tool-project.ts';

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

const copyFiles = async (params: {
  sourceFolderPath: string;
  targetFolderPath: string;
  // Relative to both folders.
  filePaths: string[];
}): Promise<void> =>
{
  await mkdir(params.targetFolderPath, { recursive: true });

  for (const filePath of params.filePaths)
  {
    const targetPath = join(params.targetFolderPath, filePath);

    await mkdir(dirname(targetPath), { recursive: true });
    await copyFile(join(params.sourceFolderPath, filePath), targetPath);
  }
};

// Answers the paths of the copied files within the package. An error of the file system is thrown as it is.
export const copyCrateSources = async (params: {
  crate: ProofCrate;
  crateFolderPath: string;
  isSourcePath: SourcePathPredicate;
}): Promise<string[]> =>
{
  const filePaths = await findSourceFolderFilePaths(params.crate.folderPath);
  const sourcePaths = filePaths.filter((filePath) => params.isSourcePath(params.crate, filePath));

  await copyFiles({
    sourceFolderPath: params.crate.folderPath,
    targetFolderPath: params.crateFolderPath,
    filePaths: sourcePaths,
  });

  return sourcePaths;
};

// The files of tests/, since a test can read any of them. A folder whose name starts with a dot is left out at any depth,
// and so is a file with such a name directly below tests/, which the tool would run though it names no test file.
const findTestFolderFilePaths = async (packageFolderPath: string): Promise<string[]> =>
{
  const filePaths = await findFolderFilePaths(packageFolderPath, [TESTS_FOLDER_NAME]);

  return filePaths.filter((filePath) => !filePath.startsWith(`${TESTS_FOLDER_NAME}/.`));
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
  crateName: PackageName;
  // Relative to the folder of the crate.
  path: string;
  integrity: Integrity;
};

// Of the copy alone, so an edit of the package meanwhile never counts.
const loadProofInputFiles = async (params: {
  crate: ProofCrate;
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
  const crateEntries = toolProject.crates
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((crate) =>
    {
      return [
        crate.name,
        crate.version,
        crate.kind,
        crate.rootFilePath,
        crate.dependencyNames,
        crate.unprovedModules,
        crate.axioms,
      ];
    });
  const programEntries = toolProject.programs
    .toSorted((left, right) => compareCodeUnits(left.name, right.name))
    .map((program) => [program.name, program.crate.name, program.folderPath, program.rootFilePath]);
  const fileEntries = inputFiles
    .toSorted((left, right) =>
    {
      return compareCodeUnits(left.crateName, right.crateName) || compareCodeUnits(left.path, right.path);
    })
    .map((file) => [file.crateName, file.path, file.integrity]);
  const inputText = JSON.stringify({
    proofSystem: [basis.proofSystem.name, basis.proofSystem.methodVersion],
    compilerIntegrity: basis.compilerIntegrity,
    rootName: toolProject.rootCrate.name,
    crates: crateEntries,
    programs: programEntries,
    programFaults: toolProject.programErrors.map((error) => error.message),
    files: fileEntries,
  });

  return computeIntegrity(new TextEncoder().encode(inputText));
};

export type WrittenProject = {
  // The crates whose package holds no regular file at the path of its root.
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

      const programCrates = params.toolProject.programs.map((program) => program.crate);

      for (const crate of [...params.toolProject.crates, ...programCrates])
      {
        const crateFolderPath = join(
          params.folders.projectFolderPath,
          getCrateFolderPath(params.toolProject.crateFolderPaths, crate.name),
        );
        const copiedPaths = await copyCrateSources({
          crate: crate,
          crateFolderPath: crateFolderPath,
          isSourcePath: params.toolProject.isSourcePath,
        });

        inputFiles.push(
          ...await loadProofInputFiles({ crate: crate, crateFolderPath: crateFolderPath, copiedPaths: copiedPaths }),
        );

        // A program without its root file is a fault of the programs already.
        if (params.toolProject.crates.includes(crate) && !copiedPaths.includes(crate.rootFilePath))
        {
          rootlessCrateNames.push(crate.name);
        }
      }

      if (params.toolProject.testFiles !== null)
      {
        const packageFolderPath = params.toolProject.rootCrate.folderPath;

        await copyFiles({
          sourceFolderPath: packageFolderPath,
          targetFolderPath: params.folders.projectFolderPath,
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
