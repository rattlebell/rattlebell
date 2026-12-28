import type { ForeignDependencySource } from './foreign-package.ts';

import { toForeignFolderPath } from './foreign-folders.ts';

// The host stands right behind the scheme and the user, so a host such as github.com.example.org or a path that names
// GitHub never passes. The first form is a URL or an address without a scheme, the second one the form of scp.
const githubUrlExpression =
  /^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?)?(?:www\.)?github\.com(?::[0-9]+)?\/([a-z0-9-]+)\/[^/?#]/iu;
const githubScpExpression = /^(?:[^/@:]*@)?github\.com:([a-z0-9-]+)\/[^/?#]/iu;

export const toOriginSource = (origin: string): ForeignDependencySource =>
{
  const owner = (githubUrlExpression.exec(origin) ?? githubScpExpression.exec(origin))?.[1];

  return owner === undefined
    ? { kind: 'other', origin: origin }
    : { kind: 'github', owner: owner, origin: origin };
};

export const toPathSource = (filePath: string, folderText: string): ForeignDependencySource =>
{
  const folderPath = toForeignFolderPath(folderText);

  return folderPath === null
    ? { kind: 'other', origin: folderText }
    : { kind: 'path', folder: { file: filePath, path: folderPath } };
};
