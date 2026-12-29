import type { TestFileName } from '@rattlebell/contract/names';

import type { FolderEntryFile, FolderEntryFolder, PackageEntry } from './package-entries.ts';
import type { PackageTestFiles } from './proof-system.ts';

import { posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { TEST_FILE_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { testFileNameSchema } from '@rattlebell/contract/names';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { findRootFileNames } from './crate-folders.ts';
import { buildEntryFault, formatEntryPath, loadFolderEntries, loadPackageEntries } from './package-entries.ts';
import { findFolderLinkPaths } from './package-sources.ts';
import { INTERNAL_CRATES_FOLDER_NAME } from './source-folders.ts';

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
  const pathText = formatEntryPath(path);
  const name = testFileNameSchema.safeParse(nameText);

  return name.success
    ? { kind: 'found', entry: { name: name.data, path: path } }
    : buildEntryFault(
      `${pathText} names no test file: a name is ASCII letters, digits, "_", "-", and ".", starts with a letter, a digit, or "_", and has at most ${TEST_FILE_NAME_MAX_LENGTH} characters`,
    );
};

const readTestFolder = (folder: FolderEntryFolder): PackageEntry<TestFile> | null =>
{
  const [rootFileName, otherRootFileName] = findRootFileNames(folder.entries, 'program');

  if (rootFileName === undefined)
  {
    return null;
  }

  if (otherRootFileName !== undefined)
  {
    return buildEntryFault(
      `the folder ${formatEntryPath(folder.path)} holds main.rt and main.rs, and a test program has one root file`,
    );
  }

  return readTestFile(folder.name, `${folder.path}/${rootFileName}`);
};

const readTestEntry = (entry: FolderEntryFile | FolderEntryFolder): PackageEntry<TestFile> | null =>
{
  if (entry.kind === 'folder')
  {
    return readTestFolder(entry);
  }

  return findSourceLanguage(entry.name) === 'rattle'
    ? readTestFile(posix.parse(entry.name).name, entry.path)
    : null;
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

    const pathsText = `${formatEntryPath(namesake.path)} and ${formatEntryPath(testFile.path)}`;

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
    .map((linkPath) => `${formatEntryPath(linkPath)} is a link, and ${LINK_CLAUSE}`);
};

// No run takes the tests beside the code of an internal crate, so they would be left out in silence.
const findInternalCrateFaults = async (packageFolderPath: string): Promise<string[]> =>
{
  const entries = await loadFolderEntries(packageFolderPath, INTERNAL_CRATES_FOLDER_NAME);
  const crateFolders = typeof entries === 'string' ? [] : entries.filter((entry) => entry.kind === 'folder');

  return crateFolders
    .filter((folder) => folder.entries.some((entry) => entry.name === TESTS_FOLDER_NAME && entry.isDirectory()))
    .map((folder) =>
    {
      const testsPath = formatEntryPath(`${folder.path}/${TESTS_FOLDER_NAME}`);

      return `no test run takes the folder ${testsPath}, since the test files of a package stand in its own folder ${TESTS_FOLDER_NAME}`;
    });
};

// Reads the names of the files alone. An error of the file system is thrown as it is.
export const loadPackageTestFiles = async (packageFolderPath: string): Promise<PackageTestFiles> =>
{
  const entries = await loadPackageEntries({
    packageFolderPath: packageFolderPath,
    folderName: TESTS_FOLDER_NAME,
    linkClause: LINK_CLAUSE,
    nestedPackages: 'left-alone',
    readEntry: (entry) => Promise.resolve(readTestEntry(entry)),
  });

  return {
    found: [...new Set(entries.found.map((testFile) => testFile.name))],
    faults: [
      ...entries.faults,
      ...await findNestedLinkFaults(packageFolderPath),
      ...listNamesakeFaults(entries.found),
      ...await findInternalCrateFaults(packageFolderPath),
    ],
  };
};
