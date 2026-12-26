import { dirname, join, relative, resolve, sep } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Range, Version } from '@rattlebell/contract/versions';

import { dependencyListNames, MANIFEST_FILE_NAME, manifestSchema } from '@rattlebell/contract/manifest';
import { isVersionSatisfying } from '@rattlebell/contract/versions';

import type { JsonFileSchema } from '../resolve/json-text.ts';
import type { LocalPackage } from '../resolve/resolve.ts';

import { loadJsonFile, saveJsonFile, sortKeysByCodeUnit } from './json-file.ts';

export type Project = {
  // The folder of rattlebell.json, which holds rattlebell.lock and .rattlebell/ too.
  folderPath: string;
  manifest: Manifest;
};

type ManifestField = keyof typeof manifestSchema.shape;

const buildInvalidManifestError = (params: {
  manifestPath: string;
  problem: string;
  correction: string;
}): BellError =>
{
  return {
    code: 'invalid-manifest',
    message: `${params.manifestPath} is not a valid manifest: ${params.problem}.`,
    fix: `Open ${params.manifestPath} and ${params.correction}, then run the command again.`,
  };
};

// The manifest of exactly this folder: manifest-not-found when it holds none, invalid-manifest when it does not parse.
// Without another schema it reads the form of a project, which refuses a key it does not know.
export const loadManifest = async (
  folderPath: string,
  schema: JsonFileSchema<Manifest> = manifestSchema,
): Promise<BellResult<Manifest>> =>
{
  const manifestPath = join(folderPath, MANIFEST_FILE_NAME);
  const outcome = await loadJsonFile({ filePath: manifestPath, schema: schema });

  switch (outcome.kind)
  {
    case 'parsed':
    {
      return { success: true, value: outcome.value };
    }
    case 'absent':
    {
      return {
        success: false,
        error: {
          code: 'manifest-not-found',
          message: `The folder ${folderPath} holds no ${MANIFEST_FILE_NAME}.`,
          fix:
            `Create ${MANIFEST_FILE_NAME} by running bell init in ${folderPath}, or correct the path that leads to ${folderPath} if the package lives in another folder.`,
        },
      };
    }
    case 'not-json':
    {
      return {
        success: false,
        error: buildInvalidManifestError({
          manifestPath: manifestPath,
          problem: `it is not JSON (${outcome.syntaxError})`,
          correction: 'repair the JSON syntax at the place the error names',
        }),
      };
    }
    case 'invalid':
    {
      return {
        success: false,
        error: buildInvalidManifestError({
          manifestPath: manifestPath,
          problem: outcome.issueList,
          correction: 'correct each field the issues name, and remove each unknown key',
        }),
      };
    }
    case 'unreadable':
    {
      return {
        success: false,
        error: buildInvalidManifestError({
          manifestPath: manifestPath,
          problem: `it cannot be read (${outcome.systemCode})`,
          correction:
            `make it a readable file for the current user, which the system error ${outcome.systemCode} refused`,
        }),
      };
    }
  }
};

// The nearest folder upward from startFolderPath that holds a manifest.
export const loadProject = async (startFolderPath: string): Promise<BellResult<Project>> =>
{
  const absoluteStartFolderPath = resolve(startFolderPath);
  let folderPath = absoluteStartFolderPath;

  for (;;)
  {
    const manifest = await loadManifest(folderPath);

    if (manifest.success)
    {
      return { success: true, value: { folderPath: folderPath, manifest: manifest.value } };
    }

    if (manifest.error.code !== 'manifest-not-found')
    {
      return manifest;
    }

    const parentFolderPath = dirname(folderPath);

    if (parentFolderPath === folderPath)
    {
      return {
        success: false,
        error: {
          code: 'manifest-not-found',
          message: `No ${MANIFEST_FILE_NAME} was found in ${absoluteStartFolderPath} or any folder above it.`,
          fix:
            `Run bell init in the folder of the project to create ${MANIFEST_FILE_NAME}, or run the command from inside a folder of a project that has one.`,
        },
      };
    }

    folderPath = parentFolderPath;
  }
};

const buildManifestMismatchError = (params: {
  dependingManifestPath: string;
  dependencyName: string;
  folderPath: string;
  foundName: PackageName;
}): BellError =>
{
  return {
    code: 'manifest-mismatch',
    message:
      `${params.dependingManifestPath} depends on "${params.dependencyName}" at ${params.folderPath}, but the package there is named "${params.foundName}".`,
    fix:
      `In ${params.dependingManifestPath}, rename the dependency "${params.dependencyName}" to "${params.foundName}", or point its path at the folder of the package named "${params.dependencyName}".`,
  };
};

const buildPathVersionUnsatisfiedError = (params: {
  dependingManifestPath: string;
  dependencyName: string;
  range: Range;
  folderPath: string;
  foundVersion: Version;
}): BellError =>
{
  return {
    code: 'version-unsatisfied',
    message:
      `${params.dependingManifestPath} depends on "${params.dependencyName}" ${params.range} at ${params.folderPath}, but the package there is version ${params.foundVersion}.`,
    fix: `Set the version in ${
      join(params.folderPath, MANIFEST_FILE_NAME)
    } to one that ${params.range} takes, or change the "version" of "${params.dependencyName}" in ${params.dependingManifestPath} to a range that takes ${params.foundVersion}, such as "^${params.foundVersion}", then run the command again.`,
  };
};

const buildResolutionConflictError = (params: {
  name: PackageName;
  firstFolderPath: string;
  secondFolderPath: string;
}): BellError =>
{
  return {
    code: 'resolution-conflict',
    message:
      `Two folders hold a package named "${params.name}": ${params.firstFolderPath} and ${params.secondFolderPath}.`,
    fix:
      `A build holds each package name once. Point every path dependency named "${params.name}" at one of ${params.firstFolderPath} and ${params.secondFolderPath}, or rename the package in one of them.`,
  };
};

const toProjectRelativePath = (projectFolderPath: string, folderPath: string): string =>
{
  return relative(projectFolderPath, folderPath).split(sep).join('/');
};

// The path dependencies of the project, and of theirs, by crate name.
export const loadLocalPackages = async (project: Project): Promise<BellResult<Record<PackageName, LocalPackage>>> =>
{
  const localPackages: Record<PackageName, LocalPackage> = {};
  const manifestByFolderPath = new Map<string, Manifest>([[project.folderPath, project.manifest]]);
  const folderPathByName = new Map<PackageName, string>([[project.manifest.name, project.folderPath]]);
  const queue: Project[] = [project];

  // The loop reaches the packages pushed while it runs, so the walk goes breadth first.
  for (const depending of queue)
  {
    const dependingManifestPath = join(depending.folderPath, MANIFEST_FILE_NAME);

    for (const [dependencyName, dependency] of Object.entries(depending.manifest.dependencies))
    {
      if (typeof dependency === 'string')
      {
        continue;
      }

      const folderPath = resolve(depending.folderPath, dependency.path);
      const knownManifest = manifestByFolderPath.get(folderPath);
      const manifest: BellResult<Manifest> = knownManifest === undefined
        ? await loadManifest(folderPath)
        : { success: true, value: knownManifest };

      if (!manifest.success)
      {
        return manifest;
      }

      if (manifest.value.name !== dependencyName)
      {
        return {
          success: false,
          error: buildManifestMismatchError({
            dependingManifestPath: dependingManifestPath,
            dependencyName: dependencyName,
            folderPath: folderPath,
            foundName: manifest.value.name,
          }),
        };
      }

      if (dependency.version !== undefined && !isVersionSatisfying(manifest.value.version, dependency.version))
      {
        return {
          success: false,
          error: buildPathVersionUnsatisfiedError({
            dependingManifestPath: dependingManifestPath,
            dependencyName: dependencyName,
            range: dependency.version,
            folderPath: folderPath,
            foundVersion: manifest.value.version,
          }),
        };
      }

      if (knownManifest !== undefined)
      {
        continue;
      }

      const otherFolderPath = folderPathByName.get(manifest.value.name);

      if (otherFolderPath !== undefined)
      {
        return {
          success: false,
          error: buildResolutionConflictError({
            name: manifest.value.name,
            firstFolderPath: otherFolderPath,
            secondFolderPath: folderPath,
          }),
        };
      }

      manifestByFolderPath.set(folderPath, manifest.value);
      folderPathByName.set(manifest.value.name, folderPath);
      localPackages[manifest.value.name] = {
        manifest: manifest.value,
        path: toProjectRelativePath(project.folderPath, folderPath),
      };
      queue.push({ folderPath: folderPath, manifest: manifest.value });
    }
  }

  return { success: true, value: localPackages };
};

// The fields in the order of the schema, each one that equals its default left out, each list of dependencies by name.
const toManifestDocument = (manifest: Manifest): Record<string, unknown> =>
{
  const document: Record<string, unknown> = {};
  // Object.keys widens the keys of the shape to string; the shape itself declares them.
  const fields = Object.keys(manifestSchema.shape) as ManifestField[];

  for (const field of fields)
  {
    const listName = dependencyListNames.find((candidate) => candidate === field);
    const value = listName === undefined ? manifest[field] : sortKeysByCodeUnit<unknown>(manifest[listName]);
    const fieldDefault = manifestSchema.shape[field].safeParse(undefined);

    if (fieldDefault.success && JSON.stringify(fieldDefault.data) === JSON.stringify(value))
    {
      continue;
    }

    document[field] = value;
  }

  return document;
};

export const saveManifest = (params: {
  folderPath: string;
  manifest: Manifest;
}): Promise<BellResult<null>> =>
{
  return saveJsonFile({
    filePath: join(params.folderPath, MANIFEST_FILE_NAME),
    value: toManifestDocument(params.manifest),
  });
};
