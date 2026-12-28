import type { Metafile } from 'esbuild';

import type { BundledPackage, ThirdPartyNoticesFailure } from './third-party-notices.ts';

import { existsSync } from 'node:fs';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { findPackageNameInPath } from './third-party-notices.ts';

export type BundledPackagesLoad = {
  packages: BundledPackage[];
  failures: ThirdPartyNoticesFailure[];
};

type PackageRoot = {
  name: string;
  rootPath: string;
};

const LICENSE_FILE_NAME_PATTERN = /^(licen[cs]e|copying)(\.[a-z]+)?$/i;

const findPackageRoot = (filePath: string): PackageRoot | null =>
{
  const name = findPackageNameInPath(filePath);

  if (name === null)
  {
    return null;
  }

  const marker = join('node_modules', name);
  const rootPath = filePath.slice(0, filePath.lastIndexOf(marker) + marker.length);

  return { name: name, rootPath: rootPath };
};

// The lookup of node: the nearest node_modules/<name> in a folder above the root, skipping node_modules folders.
const findInstalledPackagePath = (fromRootPath: string, packageName: string): string | null =>
{
  let folderPath = fromRootPath;

  while (folderPath !== dirname(folderPath))
  {
    const candidatePath = join(folderPath, 'node_modules', packageName);

    if (basename(folderPath) !== 'node_modules' && existsSync(join(candidatePath, 'package.json')))
    {
      return candidatePath;
    }

    folderPath = dirname(folderPath);
  }

  return null;
};

const parseSourceMapSources = (sourceMapText: string): string[] | null =>
{
  try
  {
    const sourceMap: unknown = JSON.parse(sourceMapText);

    if (
      typeof sourceMap !== 'object' || sourceMap === null || !('sources' in sourceMap)
      || !Array.isArray(sourceMap.sources)
    )
    {
      return null;
    }

    return sourceMap.sources.filter((source): source is string => typeof source === 'string');
  }
  catch
  {
    return null;
  }
};

const loadBundledPackage = async (rootPath: string): Promise<BundledPackage> =>
{
  const manifestPath = join(rootPath, 'package.json');
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));

  if (
    typeof manifest !== 'object' || manifest === null || !('name' in manifest) || typeof manifest.name !== 'string'
    || !('version' in manifest) || typeof manifest.version !== 'string'
  )
  {
    throw new Error(`${manifestPath} holds no name and version as strings.`);
  }

  const license = 'license' in manifest && typeof manifest.license === 'string' ? manifest.license : null;
  const dependencies = 'dependencies' in manifest && typeof manifest.dependencies === 'object'
      && manifest.dependencies !== null
    ? Object.keys(manifest.dependencies)
    : [];
  const licenseFileNames = (await readdir(rootPath)).filter((fileName) => LICENSE_FILE_NAME_PATTERN.test(fileName))
    .toSorted();
  const licenseFileTexts = await Promise.all(
    licenseFileNames.map((fileName) => readFile(join(rootPath, fileName), 'utf8')),
  );

  return {
    name: manifest.name,
    version: manifest.version,
    license: license,
    dependencyNames: dependencies,
    licenseFileTexts: licenseFileTexts,
  };
};

// A prebundle names the packages it inlines in the sources of the source map beside it.
export const loadBundledPackages = async (params: {
  metafile: Metafile;
  workingDirectory: string;
}): Promise<BundledPackagesLoad> =>
{
  const rootPaths = new Set<string>();
  const failures: ThirdPartyNoticesFailure[] = [];

  for (const inputPath of Object.keys(params.metafile.inputs))
  {
    const filePath = resolve(params.workingDirectory, inputPath);
    const packageRoot = findPackageRoot(filePath);

    if (packageRoot === null)
    {
      continue;
    }

    const realRootPath = await realpath(packageRoot.rootPath);
    rootPaths.add(realRootPath);

    const sourceMapPath = `${filePath}.map`;

    if (!existsSync(sourceMapPath))
    {
      continue;
    }

    const sources = parseSourceMapSources(await readFile(sourceMapPath, 'utf8'));

    if (sources === null)
    {
      failures.push({ reason: 'source-map-unparsable', sourceMapPath: sourceMapPath });

      continue;
    }

    const inlinedNames = new Set(
      sources.map(findPackageNameInPath).filter((name): name is string => name !== null && name !== packageRoot.name),
    );

    for (const inlinedName of inlinedNames)
    {
      // The installed copy satisfies the range the prebundle declares; the copy it inlines may be another version of it.
      const installedPath = findInstalledPackagePath(realRootPath, inlinedName);

      if (installedPath === null)
      {
        failures.push({
          reason: 'source-map-package-not-installed',
          packageId: packageRoot.name,
          packageName: inlinedName,
        });

        continue;
      }

      rootPaths.add(await realpath(installedPath));
    }
  }

  const packages = await Promise.all([...rootPaths].map(loadBundledPackage));

  return { packages: packages, failures: failures };
};
