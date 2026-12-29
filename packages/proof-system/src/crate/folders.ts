import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { Dirent } from 'node:fs';
import type { z } from 'zod';

import type { FolderEntryFolder, NestedPackageRule, PackageEntry } from '../package/entries.ts';
import type { CrateFolder, PackageEntries, ProofCrate } from '../proof-system.ts';

import { join } from 'node:path';

import { formatAsciiJsonString } from '@rattlebell/archive/rules';
import { PACKAGE_LOCAL_NAME_MAX_LENGTH } from '@rattlebell/contract/limits';
import { findSourceLanguage } from '@rattlebell/contract/source-language';

import { buildEntryFault, listEntries, loadPackageEntries } from '../package/entries.ts';
import { CODE_FOLDER_NAME, crateRootFileNames } from '../source-folders.ts';

// Those of the regular files alone, the name a new project takes first.
export const findRootFileNames = (entries: Dirent[], kind: ProofCrate['kind']): string[] =>
{
  return crateRootFileNames[kind].filter((name) => entries.some((entry) => entry.name === name && entry.isFile()));
};

export type ReadCrateFolder<TFolderName> = {
  name: TFolderName;
  // Relative to the package.
  path: string;
  entries: Dirent[];
  // What stands directly below its src/; none where it holds no such folder.
  codeEntries: Dirent[];
};

type CrateFoldersParams<TNameSchema extends z.ZodType, TName> = {
  packageFolderPath: string;
  // The folder that holds the crates.
  folderName: string;
  kind: ProofCrate['kind'];
  // What a fault calls one of the crates, such as program.
  noun: string;
  // Such as bins/serve with src/main.rt.
  exampleText: string;
  // A file of one right in the folder is a fault, since it looks like a part of a crate.
  looseLanguages: SourceLanguage[];
  nestedPackages: NestedPackageRule;
  folderNameSchema: TNameSchema;
  // Names the crate, or says what else about its folder is wrong.
  judgeFolder: (folder: ReadCrateFolder<z.output<TNameSchema>>) => PackageEntry<TName>;
};

const loadCodeEntries = async (packageFolderPath: string, folder: FolderEntryFolder): Promise<Dirent[]> =>
{
  return folder.entries.some((entry) => entry.name === CODE_FOLDER_NAME && entry.isDirectory())
    ? listEntries(join(packageFolderPath, folder.path, CODE_FOLDER_NAME))
    : [];
};

const readCrateFolder = async <TNameSchema extends z.ZodType, TName>(
  params: CrateFoldersParams<TNameSchema, TName>,
  folder: FolderEntryFolder,
): Promise<PackageEntry<CrateFolder<TName>>> =>
{
  const folderText = formatAsciiJsonString(folder.path);
  const folderName = params.folderNameSchema.safeParse(folder.name);

  if (!folderName.success)
  {
    return buildEntryFault(
      `the folder ${folderText} names no ${params.noun}: a name is lower-case letters and digits in segments joined by single underscores, at most ${PACKAGE_LOCAL_NAME_MAX_LENGTH} characters`,
    );
  }

  const codeEntries = await loadCodeEntries(params.packageFolderPath, folder);
  const judged = params.judgeFolder({
    name: folderName.data,
    path: folder.path,
    entries: folder.entries,
    codeEntries: codeEntries,
  });

  if (judged.kind === 'fault')
  {
    return judged;
  }

  const [rootFileName, otherRootFileName] = findRootFileNames(codeEntries, params.kind);
  const rootFilePaths = crateRootFileNames[params.kind].map((name) => `${CODE_FOLDER_NAME}/${name}`);

  if (rootFileName === undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds no regular file at ${rootFilePaths.join(' or ')}, so it is no ${params.noun}`,
    );
  }

  if (otherRootFileName !== undefined)
  {
    return buildEntryFault(
      `the folder ${folderText} holds ${rootFilePaths.join(' and ')}, and each ${params.noun} has one root file`,
    );
  }

  return {
    kind: 'found',
    entry: { name: judged.entry, folderPath: folder.path, rootFilePath: `${CODE_FOLDER_NAME}/${rootFileName}` },
  };
};

// Reads one folder of a package whose folders are crates each, and of the files the names alone. An error of the file
// system is thrown as it is.
export const loadCrateFolders = async <TNameSchema extends z.ZodType, TName>(
  params: CrateFoldersParams<TNameSchema, TName>,
): Promise<PackageEntries<CrateFolder<TName>>> =>
{
  return loadPackageEntries({
    packageFolderPath: params.packageFolderPath,
    folderName: params.folderName,
    linkClause: 'no build and no proof follows one',
    nestedPackages: params.nestedPackages,
    readEntry: async (entry) =>
    {
      if (entry.kind === 'folder')
      {
        return readCrateFolder(params, entry);
      }

      const language = findSourceLanguage(entry.name);

      return language !== null && params.looseLanguages.includes(language)
        ? buildEntryFault(
          `${
            formatAsciiJsonString(entry.path)
          } belongs to no ${params.noun}, since each one is a folder, such as ${params.exampleText}`,
        )
        : null;
    },
  });
};
