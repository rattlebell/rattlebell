import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { ForeignFile, ForeignFiles, ForeignPackage } from './foreign-package.ts';

export const buildForeignFile = (path: string, text: string, currentFolderPath = ''): ForeignFile =>
{
  return { path: path, text: text, currentFolderPath: currentFolderPath };
};

type ReadPackage = (files: ForeignFiles) => BellResult<ForeignPackage>;

export const readValidPackage = (readPackage: ReadPackage, ...files: ForeignFiles): ForeignPackage =>
{
  const result = readPackage(files);

  if (!result.success)
  {
    throw new Error(`${result.error.message} ${result.error.fix}`);
  }

  return result.value;
};

export const readRefusal = (readPackage: ReadPackage, ...files: ForeignFiles): BellError =>
{
  const result = readPackage(files);

  if (result.success)
  {
    throw new Error(`The reader takes ${result.value.crateName}.`);
  }

  return result.error;
};
