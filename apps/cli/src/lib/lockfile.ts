import { join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { LockedCompilerToolchain, LockedPackage, LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { Overrides, ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { formatCompilerText } from '@rattlebell/contract/compilers';
import {
  findLockfileFormatError,
  lockedCompilerToolchainSchema,
  LOCKFILE_FILE_NAME,
  lockfileFormat2Schema,
} from '@rattlebell/contract/lockfile';
import { getDirectDependencies, getEffectiveRange, MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { listPackageEntries, listSortedPackageNames } from '@rattlebell/contract/names';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

import type { LocalPackage } from '../resolve/resolve.ts';
import type { FoundJsonFileOutcome, JsonFileOutcome } from './json-file.ts';

import { findLockedMacToolchain, findLockedToolchain, formatToolchainText } from '../resolve/toolchain-lock.ts';
import { loadFileText, parseJsonFileText, saveJsonFile, sortKeysByCodeUnit } from './json-file.ts';
import { collectNamesReachableFromManifest } from './locked-packages.ts';

const LOCKFILE_FROZEN_FIX =
  `Run \`bell install --no-frozen-lockfile\` outside CI to write ${LOCKFILE_FILE_NAME} from the manifests, then commit the new ${LOCKFILE_FILE_NAME}.`;

// What an error says of a lockfile it refuses.
export type LockfileWording = {
  // What the message calls the lockfile, such as its path.
  lockfileText: string;
  damagedFix: string;
  // For a lockfile of another format; null takes the fix findLockfileFormatError has for the format.
  otherFormatFix: string | null;
};

const buildProjectLockfileWording = (projectFolderPath: string): LockfileWording =>
{
  const filePath = join(projectFolderPath, LOCKFILE_FILE_NAME);

  return {
    lockfileText: filePath,
    damagedFix:
      `${filePath} is damaged. Restore it from version control, such as with \`git checkout -- ${LOCKFILE_FILE_NAME}\` in the folder of the project, or delete ${filePath} and run \`bell install --no-frozen-lockfile\` outside CI, then commit the new ${LOCKFILE_FILE_NAME}.`,
    otherFormatFix: null,
  };
};

const buildDamagedLockfileError = (wording: LockfileWording, fault: string): BellError =>
{
  return { code: 'invalid-lockfile', message: `${wording.lockfileText} ${fault}.`, fix: wording.damagedFix };
};

const findOtherFormatError = (wording: LockfileWording, json: unknown): BellError | null =>
{
  const error = findLockfileFormatError({ json: json, filePath: wording.lockfileText });

  if (error === null || wording.otherFormatFix === null)
  {
    return error;
  }

  return { ...error, fix: wording.otherFormatFix };
};

type LockfileOutcome = JsonFileOutcome<LockfileFormat2> & {
  // Only for a local file with conflict markers. Keep the same read for both sides of the merge.
  conflictText?: string;
};

export const loadLockfileOutcome = async (projectFolderPath: string): Promise<LockfileOutcome> =>
{
  const file = await loadFileText(join(projectFolderPath, LOCKFILE_FILE_NAME));

  if (file.kind !== 'text')
  {
    return file;
  }

  const outcome = parseJsonFileText(file.text, lockfileFormat2Schema, 'project');

  return outcome.kind === 'not-json' && /^\uFEFF?<<<<<<<(?: |$)/mu.test(file.text)
    ? { ...outcome, conflictText: file.text }
    : outcome;
};

// A lockfile of another format is an error that says what to do.
export const foundLockfileOutcomeToResult = (
  wording: LockfileWording,
  outcome: FoundJsonFileOutcome<LockfileFormat2>,
): BellResult<LockfileFormat2> =>
{
  switch (outcome.kind)
  {
    case 'parsed':
      return { success: true, value: outcome.value };
    case 'unreadable':
      return {
        success: false,
        error: buildDamagedLockfileError(wording, `cannot be read: ${outcome.systemCode}`),
      };
    case 'not-json':
      return {
        success: false,
        error: buildDamagedLockfileError(wording, `is not JSON: ${outcome.syntaxError}`),
      };
    case 'invalid':
      return {
        success: false,
        error: findOtherFormatError(wording, outcome.json)
          ?? buildDamagedLockfileError(wording, `does not match the lockfile format: ${outcome.issueList}`),
      };
  }
};

// Null for a project without a lockfile.
export const lockfileOutcomeToResult = (
  projectFolderPath: string,
  outcome: LockfileOutcome,
): BellResult<LockfileFormat2 | null> =>
{
  if (outcome.conflictText !== undefined)
  {
    return {
      success: false,
      error: {
        code: 'invalid-lockfile',
        message: `${join(projectFolderPath, LOCKFILE_FILE_NAME)} holds a merge conflict.`,
        fix:
          `Resolve any conflict in ${MANIFEST_FILE_NAME} first, then run \`bell install --no-frozen-lockfile\` outside CI and review ${LOCKFILE_FILE_NAME}.`,
      },
    };
  }

  return outcome.kind === 'absent'
    ? { success: true, value: null }
    : foundLockfileOutcomeToResult(buildProjectLockfileWording(projectFolderPath), outcome);
};

export const loadLockfile = async (projectFolderPath: string): Promise<BellResult<LockfileFormat2 | null>> =>
{
  return lockfileOutcomeToResult(projectFolderPath, await loadLockfileOutcome(projectFolderPath));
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
  lockfile: LockfileFormat2;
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
    // The schema answers the keys in its own order.
    canonicalLockfile['toolchain'] = lockedCompilerToolchainSchema.parse(params.lockfile.toolchain);
  }

  if (params.lockfile.macToolchain !== undefined)
  {
    canonicalLockfile['macToolchain'] = lockedCompilerToolchainSchema.parse(params.lockfile.macToolchain);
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

const findToolchainMismatch = (params: {
  locked: LockedCompilerToolchain | null;
  pin: ProjectManifest['rattle'];
}): string | null =>
{
  if (params.pin === null)
  {
    return params.locked === null
      ? null
      : `it locks ${formatCompilerText(params.locked.compiler)}, but ${MANIFEST_FILE_NAME} pins no toolchain`;
  }

  if (findLockedToolchain(params.locked, params.pin) !== null)
  {
    return null;
  }

  const lockedText = params.locked === null ? 'no toolchain' : formatCompilerText(params.locked.compiler);

  return `it locks ${lockedText}, but ${MANIFEST_FILE_NAME} pins ${params.pin}`;
};

const findMacToolchainMismatch = (lockfile: LockfileFormat2): string | null =>
{
  const { toolchain, macToolchain } = lockfile;

  if (macToolchain === undefined)
  {
    return null;
  }

  return toolchain !== undefined && findLockedMacToolchain(lockfile, toolchain.compiler) !== null
    ? null
    : `it locks ${formatToolchainText(macToolchain.compiler)}, which is not the compiler its toolchain names`;
};

const findDependencyMismatch = (params: {
  name: PackageName;
  dependency: ProjectManifest['dependencies'][PackageName];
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
  manifest: ProjectManifest;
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
  rootManifest: ProjectManifest;
  packages: LockfileFormat2['packages'];
}): string[] =>
{
  const reachedFrom = collectNamesReachableFromManifest(params.rootManifest, params.packages);

  return listSortedPackageNames(params.packages)
    .filter((name) => !reachedFrom.has(name))
    .map((name) => `${name} is locked but no manifest reaches it, so an install would prune it`);
};

export const validateFrozenLockfile = (params: {
  lockfile: LockfileFormat2 | null;
  rootManifest: ProjectManifest;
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
  const toolchainMismatch = findToolchainMismatch({
    locked: params.lockfile.toolchain ?? null,
    pin: params.rootManifest.rattle,
  });
  const mismatches = [
    ...[toolchainMismatch, findMacToolchainMismatch(params.lockfile), overridesMismatch]
      .filter((mismatch) => mismatch !== null),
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
    ...findUnreachedPackageMismatches({ rootManifest: params.rootManifest, packages: params.lockfile.packages }),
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
