import type { TestFileName } from '@rattlebell/contract/names';
import type { Dirent } from 'node:fs';

import type { PackageEntry } from './package-entries.ts';
import type { PackageEntries, PackageTestFiles } from './proof-system.ts';

import { join, posix } from 'node:path';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';
import { TEST_FILE_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { testFileNameSchema } from '@rattlebell/contract/names';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { buildEntryFault, formatEntryPath, listEntries, loadPackageEntries } from './package-entries.ts';
import { findFolderLinkPaths } from './package-sources.ts';
import { crateRootFileNames } from './proof-project.ts';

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

const readTestFolder = async (
  packageFolderPath: string,
  folderName: string,
): Promise<PackageEntry<TestFile> | null> =>
{
  const folderPath = `${TESTS_FOLDER_NAME}/${folderName}`;
  const entries = await listEntries(join(packageFolderPath, folderPath));
  const rootEntries = crateRootFileNames.program.flatMap((name) => entries.filter((entry) => entry.name === name));
  const [rootFile, otherRootFile] = rootEntries.filter((entry) => entry.isFile());

  if (rootFile === undefined)
  {
    return null;
  }

  if (otherRootFile !== undefined)
  {
    return buildEntryFault(
      `the folder ${formatEntryPath(folderPath)} holds main.rt and main.rs, and a test program has one root file`,
    );
  }

  return readTestFile(folderName, `${folderPath}/${rootFile.name}`);
};

const readTestEntry = async (packageFolderPath: string, entry: Dirent): Promise<PackageEntry<TestFile> | null> =>
{
  if (entry.isDirectory())
  {
    return readTestFolder(packageFolderPath, entry.name);
  }

  return entry.isFile() && findSourceLanguage(entry.name) === 'rattle'
    ? readTestFile(posix.parse(entry.name).name, `${TESTS_FOLDER_NAME}/${entry.name}`)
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

const loadTestEntries = (packageFolderPath: string): Promise<PackageEntries<TestFile>> =>
{
  return loadPackageEntries({
    packageFolderPath: packageFolderPath,
    folderName: TESTS_FOLDER_NAME,
    linkClause: LINK_CLAUSE,
    readEntry: (entry) => readTestEntry(packageFolderPath, entry),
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
    ],
  };
};
