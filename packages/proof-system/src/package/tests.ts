import type { TestFileName } from '@rattlebell/contract/names';

import type { PackageEntries, PackageTestFiles } from '../proof-system.ts';
import type { FolderEntryFile, FolderEntryFolder, PackageEntry } from './entries.ts';

import { posix } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { getFileName } from '@rattlebell/contract/file-name';
import { TEST_FILE_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { testFileNameSchema } from '@rattlebell/contract/names';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { crateRootFileNames, INTERNAL_CRATES_FOLDER_NAME } from '../source-folders.ts';
import { buildEntryFault, loadFolderEntries, loadOwnFolders, loadPackageEntries } from './entries.ts';
import { findFolderFilePaths, findFolderLinkPaths } from './sources.ts';

// The tests of a package beside its code: each file of Rattle directly below tests/ is a program of tests of the name of
// that file, and so is each folder there with a root file of a program, of the name of that folder. Every other folder
// holds what the tests share.
export const TESTS_FOLDER_NAME = 'tests';

const LINK_CLAUSE = 'no test run follows one';

type TestFile = {
  name: TestFileName;
  // Relative to the package.
  path: string;
};

const readTestFile = (nameText: string, path: string): PackageEntry<TestFile> =>
{
  const pathText = formatAsciiJsonString(path);
  const name = testFileNameSchema.safeParse(nameText);

  return name.success
    ? { kind: 'found', entry: { name: name.data, path: path } }
    : buildEntryFault(
      `${pathText} names no test file: a name is ASCII letters, digits, "_", "-", and ".", starts with a letter, a digit, or "_", and has at most ${TEST_FILE_NAME_MAX_LENGTH} characters`,
    );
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

// The regular files alone, each relative to the package.
const listEntryFilePaths = (entry: FolderEntryFile | FolderEntryFolder): string[] =>
{
  return entry.kind === 'file'
    ? [entry.path]
    : entry.entries.filter((child) => child.isFile()).map((child) => `${entry.path}/${child.name}`);
};

const readTestEntry = (entry: FolderEntryFile | FolderEntryFolder): PackageEntry<TestFile> | null =>
{
  const [programPath, otherProgramPath] = listEntryFilePaths(entry).filter(isTestProgramPath);

  if (programPath === undefined)
  {
    return null;
  }

  if (otherProgramPath !== undefined)
  {
    const rootFilesText = crateRootFileNames.program.join(' and ');

    return buildEntryFault(
      `the folder ${formatAsciiJsonString(entry.path)} holds ${rootFilesText}, and a test program has one root file`,
    );
  }

  return readTestFile(entry.kind === 'folder' ? entry.name : posix.parse(entry.name).name, programPath);
};

const listNamesakeFaults = (testFiles: TestFile[]): string[] =>
{
  return testFiles.flatMap((testFile, i) =>
  {
    const namesake = testFiles.slice(0, i).find((earlier) => earlier.name === testFile.name);

    if (namesake === undefined)
    {
      return [];
    }

    const pathsText = `${formatAsciiJsonString(namesake.path)} and ${formatAsciiJsonString(testFile.path)}`;

    return [`${pathsText} are both the test file ${testFile.name}, and each needs a name of its own`];
  });
};

// The links deeper than directly below tests/, which loadPackageEntries names itself.
const findNestedLinkFaults = async (packageFolderPath: string): Promise<string[]> =>
{
  const linkPaths = await findFolderLinkPaths(packageFolderPath, [TESTS_FOLDER_NAME]);

  return linkPaths
    .filter((linkPath) => posix.dirname(linkPath) !== TESTS_FOLDER_NAME)
    .toSorted(compareCodeUnits)
    .map((linkPath) => `${formatAsciiJsonString(linkPath)} is a link, and ${LINK_CLAUSE}`);
};

// No run takes the tests beside the code of an internal crate, so they would be left out in silence.
const findInternalCrateTestsFaults = async (packageFolderPath: string): Promise<string[]> =>
{
  const crateFolders = await loadOwnFolders(packageFolderPath, INTERNAL_CRATES_FOLDER_NAME);

  return crateFolders
    .filter((folder) => folder.entries.some((entry) => entry.name === TESTS_FOLDER_NAME && entry.isDirectory()))
    .map((folder) =>
    {
      const testsPath = formatAsciiJsonString(`${folder.path}/${TESTS_FOLDER_NAME}`);

      return `no test run takes the folder ${testsPath}, since the test files of a package stand in its own folder ${TESTS_FOLDER_NAME}`;
    });
};

const loadTestEntries = (packageFolderPath: string): Promise<PackageEntries<TestFile>> =>
{
  return loadPackageEntries({
    packageFolderPath: packageFolderPath,
    folderName: TESTS_FOLDER_NAME,
    linkClause: LINK_CLAUSE,
    nestedPackages: 'left-alone',
    readEntry: (entry) => Promise.resolve(readTestEntry(entry)),
  });
};

const listTestNames = (entries: PackageEntries<TestFile>): TestFileName[] =>
{
  return [...new Set(entries.found.map((testFile) => testFile.name))];
};

// Shell completion needs only the target names. Leave the walk through every fixture for an actual test run.
export const loadPackageTestNames = async (packageFolderPath: string): Promise<TestFileName[]> =>
{
  return listTestNames(await loadTestEntries(packageFolderPath));
};

// Reads the names of the files alone. An error of the file system is thrown as it is.
export const loadPackageTestFiles = async (packageFolderPath: string): Promise<PackageTestFiles> =>
{
  const entries = await loadTestEntries(packageFolderPath);

  return {
    found: listTestNames(entries),
    faults: [
      ...entries.faults,
      ...await findNestedLinkFaults(packageFolderPath),
      ...listNamesakeFaults(entries.found),
      ...await findInternalCrateTestsFaults(packageFolderPath),
    ],
  };
};

// The files of tests/, since a test can read any of them. A folder whose name starts with a dot is left out at any depth,
// and so is a file the tool would run though loadPackageTestFiles names it nowhere: one with such a name directly below
// tests/, and a test program of a nested package.
export const findTestFolderFilePaths = async (packageFolderPath: string): Promise<string[]> =>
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
