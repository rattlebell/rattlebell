import { join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedPackage, Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest, Overrides } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { LOCKFILE_FILE_NAME, lockfileSchema } from '@rattlebell/contract/lockfile';
import { getDirectDependencies, getEffectiveRange, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { listPackageEntries } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

import type { LocalPackage } from '../resolve/resolve.ts';

import { loadJsonFile, saveJsonFile, sortKeysByCodeUnit } from './json-file.ts';
import { collectReachableNames } from './locked-packages.ts';

const LOCKFILE_FROZEN_FIX =
  `Run \`bell install --no-frozen-lockfile\` outside CI to write ${LOCKFILE_FILE_NAME} from the manifests, then commit the new ${LOCKFILE_FILE_NAME}.`;

const buildInvalidLockfileError = (filePath: string, fault: string): BellError =>
{
  return {
    code: 'invalid-lockfile',
    message: `${filePath} ${fault}.`,
    fix:
      `${filePath} is damaged. Restore it from version control, such as with \`git checkout -- ${LOCKFILE_FILE_NAME}\` in the folder of the project, or delete ${filePath} and run \`bell install --no-frozen-lockfile\` outside CI, then commit the new ${LOCKFILE_FILE_NAME}.`,
  };
};

export const loadLockfile = async (projectFolderPath: string): Promise<BellResult<Lockfile | null>> =>
{
  const filePath = join(projectFolderPath, LOCKFILE_FILE_NAME);
  const outcome = await loadJsonFile({ filePath: filePath, schema: lockfileSchema });

  switch (outcome.kind)
  {
    case 'absent':
      return { success: true, value: null };
    case 'parsed':
      return { success: true, value: outcome.value };
    case 'unreadable':
      return {
        success: false,
        error: buildInvalidLockfileError(filePath, `cannot be read: ${outcome.systemCode}`),
      };
    case 'not-json':
      return {
        success: false,
        error: buildInvalidLockfileError(filePath, `is not JSON: ${outcome.syntaxError}`),
      };
    case 'invalid':
      return {
        success: false,
        error: buildInvalidLockfileError(filePath, `does not match the lockfile format: ${outcome.issueList}`),
      };
  }
};

// For a command that cannot run without a lockfile; rerunCommandLine is the command the fix runs after the install.
export const loadInstalledLockfile = async (
  projectFolderPath: string,
  rerunCommandLine: string,
): Promise<BellResult<Lockfile>> =>
{
  const lockfile = await loadLockfile(projectFolderPath);

  if (!lockfile.success)
  {
    return lockfile;
  }

  if (lockfile.value === null)
  {
    return {
      success: false,
      error: {
        code: 'not-installed',
        message: `The project folder ${projectFolderPath} holds no ${LOCKFILE_FILE_NAME}.`,
        fix: `Run \`bell install\` in ${projectFolderPath}, then run \`${rerunCommandLine}\` again.`,
      },
    };
  }

  return { success: true, value: lockfile.value };
};

// Built field by field in the order of the schema, whatever the order of the fields it was given.
const toCanonicalLockedPackage = (lockedPackage: LockedPackage): LockedPackage =>
{
  switch (lockedPackage.source)
  {
    case 'registry':
      return {
        source: 'registry',
        version: lockedPackage.version,
        integrity: lockedPackage.integrity,
        dependencies: lockedPackage.dependencies.toSorted(),
      };
    case 'path':
      return {
        source: 'path',
        path: lockedPackage.path,
        dependencies: lockedPackage.dependencies.toSorted(),
      };
  }
};

export const saveLockfile = (params: {
  projectFolderPath: string;
  lockfile: Lockfile;
}): Promise<BellResult<null>> =>
{
  const packageEntries = Object.entries(sortKeysByCodeUnit(params.lockfile.packages))
    .map(([name, lockedPackage]) => [name, toCanonicalLockedPackage(lockedPackage)] as const);
  const canonicalLockfile: Record<string, unknown> = { formatVersion: params.lockfile.formatVersion };

  if (params.lockfile.overrides !== undefined)
  {
    canonicalLockfile['overrides'] = sortKeysByCodeUnit(params.lockfile.overrides);
  }

  canonicalLockfile['packages'] = Object.fromEntries(packageEntries);

  if (params.lockfile.toolchain !== undefined)
  {
    canonicalLockfile['toolchain'] = {
      rattle: params.lockfile.toolchain.rattle,
      target: params.lockfile.toolchain.target,
      integrity: params.lockfile.toolchain.integrity,
    };
  }

  if (params.lockfile.testedToolchain !== undefined)
  {
    const { rattle, target, integrity, port } = params.lockfile.testedToolchain;

    canonicalLockfile['testedToolchain'] = {
      rattle: rattle,
      target: target,
      integrity: integrity,
      port: {
        repository: port.repository,
        commit: port.commit,
        license: port.license,
        programLicense: port.programLicense,
      },
    };
  }

  return saveJsonFile({
    filePath: join(params.projectFolderPath, LOCKFILE_FILE_NAME),
    value: canonicalLockfile,
  });
};

const formatNameList = (names: string[]): string =>
{
  return `[${names.toSorted().join(', ')}]`;
};

const formatOverrides = (overrides: Overrides): string =>
{
  return JSON.stringify(sortKeysByCodeUnit(overrides));
};

const findOverridesMismatch = (params: {
  lockedOverrides: Overrides;
  rootOverrides: Overrides;
}): string | null =>
{
  const lockedText = formatOverrides(params.lockedOverrides);
  const rootText = formatOverrides(params.rootOverrides);

  if (lockedText === rootText)
  {
    return null;
  }

  return `it was resolved under the overrides ${lockedText}, but ${MANIFEST_FILE_NAME} holds the overrides ${rootText}`;
};

const findDependencyMismatch = (params: {
  name: PackageName;
  dependency: Manifest['dependencies'][PackageName];
  dependentName: string;
  overrides: Overrides;
  lockedPackages: Map<string, LockedPackage>;
  locals: Map<string, LocalPackage>;
}): string | null =>
{
  const lockedPackage = params.lockedPackages.get(params.name);

  if (lockedPackage === undefined)
  {
    return `${params.name}, a dependency of ${params.dependentName}, has no entry`;
  }

  if (typeof params.dependency === 'string')
  {
    if (lockedPackage.source === 'path')
    {
      return `${params.name} is locked to the path ${lockedPackage.path}, but ${params.dependentName} asks for the range ${params.dependency} of the registry`;
    }

    const effective = getEffectiveRange({
      overrides: params.overrides,
      name: params.name,
      declaredRange: params.dependency,
    });

    if (isVersionSatisfying(lockedPackage.version, effective.range))
    {
      return null;
    }

    if (effective.overriddenRange !== null)
    {
      return `${params.name} ${lockedPackage.version} does not satisfy the override ${effective.range} of ${MANIFEST_FILE_NAME}`;
    }

    return `${params.name} ${lockedPackage.version} does not satisfy ${params.dependency} of ${params.dependentName}`;
  }

  if (lockedPackage.source === 'registry')
  {
    return `${params.name} is locked to ${lockedPackage.version} of the registry, but ${params.dependentName} asks for the path ${params.dependency.path}`;
  }

  const local = params.locals.get(params.name);

  if (local === undefined)
  {
    return `${params.name} is locked to the path ${lockedPackage.path}, but ${params.dependentName} reaches no local package ${params.name}`;
  }

  if (local.path !== lockedPackage.path)
  {
    return `${params.name} is locked to the path ${lockedPackage.path}, but the local package ${params.name} of ${params.dependentName} is at ${local.path}`;
  }

  return null;
};

const findManifestMismatches = (params: {
  manifest: Manifest;
  overrides: Overrides;
  lockedPackages: Map<string, LockedPackage>;
  locals: Map<string, LocalPackage>;
}): string[] =>
{
  return listPackageEntries(getDirectDependencies(params.manifest)).flatMap(([name, dependency]) =>
  {
    const mismatch = findDependencyMismatch({
      name: name,
      dependency: dependency,
      dependentName: params.manifest.name,
      overrides: params.overrides,
      lockedPackages: params.lockedPackages,
      locals: params.locals,
    });

    return mismatch === null ? [] : [mismatch];
  });
};

const findLocalDependencyListMismatch = (params: {
  name: string;
  local: LocalPackage;
  lockedPackages: Map<string, LockedPackage>;
}): string | null =>
{
  const lockedPackage = params.lockedPackages.get(params.name);

  // A missing entry or one of the registry is the mismatch of the dependency that names this local.
  if (lockedPackage?.source !== 'path')
  {
    return null;
  }

  const lockedNames = new Set<string>(lockedPackage.dependencies);
  const declaredNames = Object.keys(getDirectDependencies(params.local.manifest));
  const sameNames = lockedNames.size === declaredNames.length
    && declaredNames.every((declaredName) => lockedNames.has(declaredName));

  if (sameNames)
  {
    return null;
  }

  return `the dependencies of ${params.name} are locked as ${
    formatNameList(lockedPackage.dependencies)
  }, but its manifest lists ${formatNameList(declaredNames)}`;
};

// Only the list of a registry entry: a path entry whose list fits its manifest has each name checked as a dependency of that manifest.
const findRegistryDependencyListMismatches = (lockedPackages: Map<string, LockedPackage>): string[] =>
{
  return [...lockedPackages].flatMap(([name, lockedPackage]) =>
  {
    if (lockedPackage.source !== 'registry')
    {
      return [];
    }

    return lockedPackage.dependencies
      .filter((dependencyName) => !lockedPackages.has(dependencyName))
      .map((dependencyName) => `${dependencyName}, a dependency of the locked ${name}, has no entry`);
  });
};

const findUnreachedPackageMismatches = (params: {
  rootManifest: Manifest;
  lockedPackages: Map<string, LockedPackage>;
}): string[] =>
{
  const reachedNames = collectReachableNames<string>({
    startNames: Object.keys(getDirectDependencies(params.rootManifest)),
    getNextNames: (name) =>
    {
      return params.lockedPackages.get(name)?.dependencies ?? [];
    },
  });

  return [...params.lockedPackages.keys()]
    .filter((name) => !reachedNames.has(name))
    .toSorted()
    .map((name) => `${name} is locked but no manifest reaches it, so an install would prune it`);
};

export const validateFrozenLockfile = (params: {
  lockfile: Lockfile | null;
  rootManifest: Manifest;
  locals: Record<PackageName, LocalPackage>;
}): BellError | null =>
{
  if (params.lockfile === null)
  {
    return {
      code: 'lockfile-frozen',
      message: `The project has no ${LOCKFILE_FILE_NAME} to install from, and a frozen install never writes one.`,
      fix: LOCKFILE_FROZEN_FIX,
    };
  }

  const lockedPackages = new Map<string, LockedPackage>(Object.entries(params.lockfile.packages));
  const locals = new Map<string, LocalPackage>(Object.entries(params.locals));
  const localManifests = [...locals.values()].map((local) => local.manifest);
  const overridesMismatch = findOverridesMismatch({
    lockedOverrides: params.lockfile.overrides ?? {},
    rootOverrides: params.rootManifest.overrides,
  });
  const mismatches = [
    ...(overridesMismatch === null ? [] : [overridesMismatch]),
    ...[params.rootManifest, ...localManifests].flatMap((manifest) =>
      findManifestMismatches({
        manifest: manifest,
        overrides: params.rootManifest.overrides,
        lockedPackages: lockedPackages,
        locals: locals,
      })
    ),
    ...[...locals].flatMap(([name, local]) =>
    {
      const mismatch = findLocalDependencyListMismatch({ name: name, local: local, lockedPackages: lockedPackages });

      return mismatch === null ? [] : [mismatch];
    }),
    ...findRegistryDependencyListMismatches(lockedPackages),
    ...findUnreachedPackageMismatches({ rootManifest: params.rootManifest, lockedPackages: lockedPackages }),
  ];

  if (mismatches.length === 0)
  {
    return null;
  }

  return {
    code: 'lockfile-frozen',
    message: `${LOCKFILE_FILE_NAME} no longer fits the manifests: ${mismatches.join('; ')}.`,
    fix: LOCKFILE_FROZEN_FIX,
  };
};
