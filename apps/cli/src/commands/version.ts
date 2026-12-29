import { join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version, VersionRaiseLevel } from '@rattlebell/contract/versions';

import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import {
  compareVersions,
  raiseVersion,
  VERSION_PART_MAX,
  VERSION_RAISE_LEVELS,
  versionSchema,
} from '@rattlebell/contract/versions';

import type { Command } from '../command.ts';

import { findProjectFolderPath, loadManifest, runWithProjectWrite, saveManifest } from '../lib/project.ts';
import { buildNext, buildStatus } from '../output/blocks.ts';

export type VersionResult = {
  manifestPath: string;
  name: PackageName;
  previousVersion: Version;
  version: Version;
};

type VersionTargetLevel = {
  kind: 'level';
  level: VersionRaiseLevel;
};

type VersionTargetExplicit = {
  kind: 'explicit';
  version: Version;
};

type VersionTarget = VersionTargetLevel | VersionTargetExplicit;

const USAGE_FIX =
  'Run `bell version patch` for a fix, `bell version minor` for a new feature, `bell version major` for a breaking change, or `bell version <version>` with a semantic version such as `bell version 1.4.0`.';

const buildArgumentCountError = (positionals: string[]): BellError =>
{
  const count = positionals.length;
  const received = count === 0 ? 'no argument' : `${count} arguments: ${positionals.join(' ')}`;

  return {
    code: 'invalid-request',
    message: `bell version takes one argument, major, minor, patch, or a version, but got ${received}.`,
    fix: USAGE_FIX,
  };
};

const buildArgumentError = (argument: string): BellError =>
{
  return {
    code: 'invalid-request',
    message: `The argument "${argument}" is not major, minor, patch, or a semantic version.`,
    fix:
      `${USAGE_FIX} Write a version as semver prints it, with no leading v and no build metadata, such as 2.0.0 or 2.0.0-rc.1.`,
  };
};

const buildVersionNotGreaterError = (params: {
  manifestPath: string;
  previousVersion: Version;
  requestedVersion: Version;
}): BellError =>
{
  const patchVersion = raiseVersion(params.previousVersion, 'patch');
  const nextStep = patchVersion === null
    ? `Run \`bell version <version>\` with a version greater than ${params.previousVersion}.`
    : `Run \`bell version patch\` to raise it to ${patchVersion}, or \`bell version <version>\` with a version greater than ${params.previousVersion}.`;

  return {
    code: 'invalid-request',
    message:
      `The version ${params.requestedVersion} is not greater than the version ${params.previousVersion} in ${params.manifestPath}.`,
    fix:
      `A published version number is never used again, so the next version must come after ${params.previousVersion}. ${nextStep}`,
  };
};

const buildRaiseUnavailableError = (params: {
  manifestPath: string;
  previousVersion: Version;
  level: VersionRaiseLevel;
}): BellError =>
{
  return {
    code: 'invalid-request',
    message:
      `The version ${params.previousVersion} in ${params.manifestPath} cannot be raised by ${params.level}: its ${params.level} part would pass ${VERSION_PART_MAX}, the largest number a part of a version holds.`,
    fix:
      `Raise another part with \`bell version major\`, \`bell version minor\`, or \`bell version patch\`, or run \`bell version <version>\` with a version greater than ${params.previousVersion} whose parts stay at or below ${VERSION_PART_MAX}.`,
  };
};

const parseVersionTarget = (argument: string): BellResult<VersionTarget> =>
{
  const level = VERSION_RAISE_LEVELS.find((candidate) => candidate === argument);

  if (level !== undefined)
  {
    return { success: true, value: { kind: 'level', level: level } };
  }

  const version = versionSchema.safeParse(argument);

  if (!version.success)
  {
    return { success: false, error: buildArgumentError(argument) };
  }

  return { success: true, value: { kind: 'explicit', version: version.data } };
};

// A raise by a level always lands above the previous version; only an explicit version can land at or below it.
const resolveNextVersion = (params: {
  target: VersionTarget;
  previousVersion: Version;
  manifestPath: string;
}): BellResult<Version> =>
{
  switch (params.target.kind)
  {
    case 'level':
    {
      const raised = raiseVersion(params.previousVersion, params.target.level);

      if (raised === null)
      {
        const raiseUnavailableError = buildRaiseUnavailableError({
          manifestPath: params.manifestPath,
          previousVersion: params.previousVersion,
          level: params.target.level,
        });

        return { success: false, error: raiseUnavailableError };
      }

      return { success: true, value: raised };
    }
    case 'explicit':
    {
      if (compareVersions(params.target.version, params.previousVersion) <= 0)
      {
        const notGreaterError = buildVersionNotGreaterError({
          manifestPath: params.manifestPath,
          previousVersion: params.previousVersion,
          requestedVersion: params.target.version,
        });

        return { success: false, error: notGreaterError };
      }

      return { success: true, value: params.target.version };
    }
  }
};

const saveVersion = async (folderPath: string, target: VersionTarget): Promise<BellResult<VersionResult>> =>
{
  const manifest = await loadManifest(folderPath);

  if (!manifest.success)
  {
    return manifest;
  }

  const manifestPath = join(folderPath, MANIFEST_FILE_NAME);
  const previousVersion = manifest.value.version;
  const version = resolveNextVersion({
    target: target,
    previousVersion: previousVersion,
    manifestPath: manifestPath,
  });

  if (!version.success)
  {
    return version;
  }

  const saved = await saveManifest({
    folderPath: folderPath,
    manifest: { ...manifest.value, version: version.value },
  });

  if (!saved.success)
  {
    return saved;
  }

  return {
    success: true,
    value: {
      manifestPath: manifestPath,
      name: manifest.value.name,
      previousVersion: previousVersion,
      version: version.value,
    },
  };
};

export const versionCommand: Command<'version', VersionResult> = {
  run: async (input, context) =>
  {
    const [argument, ...extraArguments] = input.positionals;

    if (argument === undefined || extraArguments.length > 0)
    {
      return { success: false, error: buildArgumentCountError(input.positionals) };
    }

    const target = parseVersionTarget(argument);

    if (!target.success)
    {
      return target;
    }

    const folder = await findProjectFolderPath(context.cwd);

    return folder.success
      ? runWithProjectWrite(folder.value, () => saveVersion(folder.value, target.value))
      : folder;
  },
  blocks: (result) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Raised ${formatPackageDisplayName(result.name)}`,
        detail: `${result.previousVersion} → ${result.version}`,
      }),
      buildNext({ command: 'publish', text: null }),
    ];
  },
};
