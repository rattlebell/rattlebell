import type { OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { PackageName } from '@rattlebell/contract/names';

import { findBasePath, joinPathSegments, PATH_SEPARATOR, splitPathSegments } from '../rattle-paths.ts';

type FunctionHomeModule = {
  kind: 'module';
  modulePath: string;
};

type FunctionHomeType = {
  kind: 'type';
  modulePath: string;
  // Without generics.
  path: string;
  // False for a type of another package, which no module of this one declares.
  isOfPackage: boolean;
};

type FunctionHomeTrait = {
  kind: 'trait';
  modulePath: string;
  path: string;
};

// What a reader finds the function below.
export type FunctionHome = FunctionHomeModule | FunctionHomeType | FunctionHomeTrait;

// The module a declaration stands in; the root of the crate for a path without one.
export const getModulePath = (crateName: PackageName, path: string): string =>
{
  const moduleSegments = splitPathSegments(path).slice(0, -1);

  return moduleSegments.length === 0 ? crateName : joinPathSegments(moduleSegments);
};

const isPathOfCrate = (crateName: PackageName, path: string): boolean =>
{
  return path.startsWith(`${crateName}${PATH_SEPARATOR}`);
};

// The module of the trait where the package owns it, since the type has none here.
const findForeignTypeModule = (crateName: PackageName, trait: string | null): string =>
{
  const traitPath = trait === null ? null : findBasePath(trait);

  return traitPath !== null && isPathOfCrate(crateName, traitPath) ? getModulePath(crateName, traitPath) : crateName;
};

export const findFunctionHome = (crateName: PackageName, offered: OfferedFunction): FunctionHome =>
{
  const owner = offered.owner;

  if (owner === null)
  {
    return { kind: 'module', modulePath: getModulePath(crateName, offered.path) };
  }

  switch (owner.kind)
  {
    case 'impl':
    {
      const typePath = findBasePath(owner.type) ?? owner.type;
      const isOfPackage = isPathOfCrate(crateName, typePath);

      return {
        kind: 'type',
        modulePath: isOfPackage
          ? getModulePath(crateName, typePath)
          : findForeignTypeModule(crateName, owner.trait),
        path: typePath,
        isOfPackage: isOfPackage,
      };
    }
    case 'trait':
    {
      const traitPath = findBasePath(owner.trait) ?? owner.trait;

      return { kind: 'trait', modulePath: getModulePath(crateName, traitPath), path: traitPath };
    }
  }
};
