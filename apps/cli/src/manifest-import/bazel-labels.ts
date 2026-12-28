import type { BazelModule, ModuleDependency, ModuleOverride } from './bazel-module.ts';
import type { ForeignDependency, ForeignDependencySource } from './foreign-package.ts';
import type { RattleryDependency } from './rattlery.ts';

import { RATTLE_MODULE_NAME } from './bazel-calls.ts';
import { joinFolderPaths } from './foreign-folders.ts';
import { minimumVersionToRange } from './foreign-ranges.ts';
import { toOriginSource, toPathSource } from './foreign-sources.ts';

const LIBRARY_FOLDER_PREFIX = 'library/';

export type BazelLabel = {
  // null for the repository of the file that holds the label.
  repositoryName: string | null;
  // The folder from the root of the repository; null for the one of that file.
  packagePath: string | null;
  targetName: string;
};

export const parseBazelLabel = (text: string): BazelLabel =>
{
  const packageIndex = text.indexOf('//');
  const repositoryName = text.slice(0, packageIndex === -1 ? text.length : packageIndex).replace(/^@{1,2}/u, '');

  if (packageIndex === -1)
  {
    return text.startsWith('@')
      ? { repositoryName: repositoryName, packagePath: '', targetName: repositoryName }
      : { repositoryName: null, packagePath: null, targetName: text.replace(/^:/u, '') };
  }

  const packageText = text.slice(packageIndex + 2);
  const targetIndex = packageText.indexOf(':');
  const packagePath = targetIndex === -1 ? packageText : packageText.slice(0, targetIndex);

  return {
    repositoryName: repositoryName === '' ? null : repositoryName,
    packagePath: packagePath,
    targetName: targetIndex === -1
      ? packagePath.slice(packagePath.lastIndexOf('/') + 1)
      : packageText.slice(targetIndex + 1),
  };
};

type ResolvedLabelLibrary = {
  // A crate of the toolchain, such as std.
  kind: 'library';
  crateName: string;
};

type ResolvedLabelCrate = {
  kind: 'crate';
  dependency: ForeignDependency;
  // The calls of the MODULE.bazel and the package of Rattlery it rests on.
  takenCalls: (ModuleDependency | ModuleOverride)[];
  rattleryDependency: RattleryDependency | null;
};

export type ResolvedLabel = ResolvedLabelLibrary | ResolvedLabelCrate;

// A folder on this machine that stands for the module comes first, as in Bazel.
export const resolveModuleCrate = (params: {
  crateName: string;
  moduleName: string;
  // The folder of the crate from the root of its module.
  packagePath: string;
  moduleDependency: ModuleDependency | null;
  module: BazelModule | null;
  rattleryDependency: RattleryDependency | null;
  // Where neither names a place.
  otherSource: ForeignDependencySource;
}): ResolvedLabelCrate =>
{
  const override = params.module?.overrideByModule.get(params.moduleName) ?? null;
  const version = params.moduleDependency?.version ?? null;
  const requirement = params.rattleryDependency?.requirement ?? version;
  const originSource = params.rattleryDependency === null
    ? params.otherSource
    : toOriginSource(params.rattleryDependency.address);
  const versionRange = version === null ? null : minimumVersionToRange(version);

  return {
    kind: 'crate',
    dependency: {
      crateName: params.crateName,
      requirement: requirement,
      range: params.rattleryDependency === null || params.rattleryDependency.requirement === null
        ? versionRange
        : params.rattleryDependency.range,
      source: params.module === null || override === null
        ? originSource
        : toPathSource(params.module.file.path, `${override.path}/${params.packagePath}`),
    },
    takenCalls: [params.moduleDependency, override].filter((taken) => taken !== null),
    rattleryDependency: params.rattleryDependency,
  };
};

const resolveOwnLabel = (params: {
  text: string;
  label: BazelLabel;
  packagePath: string | null;
  module: BazelModule | null;
}): ResolvedLabelCrate =>
{
  const { packagePath, targetName } = params.label;
  let source: ForeignDependencySource = { kind: 'other', origin: params.text };

  if (packagePath === null || packagePath === params.packagePath)
  {
    source = { kind: 'same-folder' };
  }
  else if (params.module !== null)
  {
    source = { kind: 'path', folder: { file: params.module.file.path, path: joinFolderPaths('', packagePath) } };
  }

  return {
    kind: 'crate',
    dependency: { crateName: targetName, requirement: null, range: null, source: source },
    takenCalls: [],
    rattleryDependency: null,
  };
};

export const resolveBazelLabel = (params: {
  text: string;
  // The current folder from the root of its repository; null where no MODULE.bazel tells it.
  packagePath: string | null;
  module: BazelModule | null;
  rattleryDependencyByModule: ReadonlyMap<string, RattleryDependency>;
}): ResolvedLabel =>
{
  const label = parseBazelLabel(params.text);
  const ownModuleName = params.module?.name ?? null;
  const isOwn = label.repositoryName === null || label.repositoryName === ownModuleName;
  const moduleDependency = params.module?.dependencyByRepository.get(label.repositoryName ?? '') ?? null;
  const moduleName = isOwn ? ownModuleName : moduleDependency?.moduleName ?? label.repositoryName;

  if (moduleName === RATTLE_MODULE_NAME && label.packagePath?.startsWith(LIBRARY_FOLDER_PREFIX))
  {
    return { kind: 'library', crateName: label.targetName };
  }

  if (isOwn || moduleName === null)
  {
    return resolveOwnLabel({
      text: params.text,
      label: label,
      packagePath: params.packagePath,
      module: params.module,
    });
  }

  return resolveModuleCrate({
    crateName: label.targetName,
    moduleName: moduleName,
    packagePath: label.packagePath ?? '',
    moduleDependency: moduleDependency,
    module: params.module,
    rattleryDependency: params.rattleryDependencyByModule.get(moduleName) ?? null,
    otherSource: moduleDependency === null ? { kind: 'other', origin: params.text } : { kind: 'unnamed' },
  });
};
