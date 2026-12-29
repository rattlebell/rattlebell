import { getFileName } from '@rattlebell/contract/file-name';

import type { ForeignDependency, ForeignDependencySource } from '../foreign/package.ts';
import type { RattleryDependency } from '../rattlery.ts';
import type { BazelModule, ModuleDependency, ModuleOverride } from './module.ts';

import { joinFolderPaths } from '../foreign/folders.ts';
import { minimumVersionToRange } from '../foreign/ranges.ts';
import { toOriginSource, toPathSource } from '../foreign/sources.ts';
import { RATTLE_MODULE_NAME } from './calls.ts';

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
    targetName: targetIndex === -1 ? getFileName(packagePath) : packageText.slice(targetIndex + 1),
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

// A folder on this machine that stands for the module comes first, as in Bazel. The address of Rattlery names the owner
// of the package, while an archive of it may lie on any host.
const findModuleSource = (params: {
  packagePath: string;
  module: BazelModule | null;
  override: ModuleOverride | null;
  rattleryDependency: RattleryDependency | null;
  otherSource: ForeignDependencySource;
}): { source: ForeignDependencySource; takenOverride: ModuleOverride | null; } =>
{
  if (params.module !== null && params.override?.kind === 'folder')
  {
    const source = toPathSource(params.module.file.path, params.override.place);

    if (source.kind !== 'path')
    {
      return { source: source, takenOverride: params.override };
    }

    const cratePath = joinFolderPaths(source.folder.path, params.packagePath);

    return {
      source: { kind: 'path', folder: { file: source.folder.file, path: cratePath } },
      takenOverride: params.override,
    };
  }

  if (params.rattleryDependency !== null)
  {
    return { source: toOriginSource(params.rattleryDependency.address), takenOverride: null };
  }

  return params.override === null
    ? { source: params.otherSource, takenOverride: null }
    : { source: toOriginSource(params.override.place), takenOverride: params.override };
};

export const resolveModuleCrate = (params: {
  crateName: string;
  moduleName: string;
  // The folder of the crate from the root of its module.
  packagePath: string;
  moduleDependency: ModuleDependency | null;
  module: BazelModule | null;
  rattleryDependency: RattleryDependency | null;
  // Where none of them names a place.
  otherSource: ForeignDependencySource;
}): ResolvedLabelCrate =>
{
  const { source, takenOverride } = findModuleSource({
    packagePath: params.packagePath,
    module: params.module,
    override: params.module?.overrideByModule.get(params.moduleName) ?? null,
    rattleryDependency: params.rattleryDependency,
    otherSource: params.otherSource,
  });
  const version = params.moduleDependency?.version ?? null;
  const requirement = params.rattleryDependency?.requirement ?? version;
  const versionRange = version === null ? null : minimumVersionToRange(version);

  return {
    kind: 'crate',
    dependency: {
      crateName: params.crateName,
      requirement: requirement,
      range: params.rattleryDependency === null || params.rattleryDependency.requirement === null
        ? versionRange
        : params.rattleryDependency.range,
      source: source,
    },
    takenCalls: [params.moduleDependency, takenOverride].filter((taken) => taken !== null),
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
  let source: ForeignDependencySource = { kind: 'other', origin: params.text };

  if (params.label.packagePath === null || params.label.packagePath === params.packagePath)
  {
    source = { kind: 'same-folder' };
  }
  else if (params.module !== null)
  {
    source = {
      kind: 'path',
      folder: { file: params.module.file.path, path: joinFolderPaths('', params.label.packagePath) },
    };
  }

  return {
    kind: 'crate',
    dependency: { crateName: params.label.targetName, requirement: null, range: null, source: source },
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
  const isOwn = label.repositoryName === null || label.repositoryName === params.module?.repositoryName;
  const moduleDependency = params.module?.dependencyByRepository.get(label.repositoryName ?? '') ?? null;
  const moduleName = isOwn ? params.module?.name ?? null : moduleDependency?.moduleName ?? label.repositoryName;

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
