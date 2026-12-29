import { programSetSchema } from '@rattlebell/contract/checks';
import { scopeSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageVersion,
  buildSpecServedProgram,
  specCompiler,
} from '@rattlebell/contract/package-document.fixtures';
import { readdir } from 'node:fs/promises';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { PackageStore } from '../lib/store.ts';
import type { ResolvedPackage } from '../resolve/published-package.ts';

import { buildSpecCrateManifest } from './project-crates.ts';
import { serveSpecTarball } from './tarballs.ts';

// Serves the tarball of version 1.0.0 of a package, and answers it as the registry lists it.
export const serveSpecVersion = (params: {
  name: string;
  rootFilePath: string;
  dependencies?: Record<string, string>;
  programNames?: string[];
}): LockedRegistryVersion =>
{
  const sourcePaths = [
    params.rootFilePath,
    ...(params.programNames ?? []).map((name) => `bins/${name}/src/main.rt`),
  ];

  return serveSpecTarball({
    manifest: buildSpecCrateManifest({
      name: params.name,
      root: params.rootFilePath,
      dependencies: params.dependencies ?? {},
    }),
    files: Object.fromEntries(sourcePaths.map((path) => [path, `// ${params.name}\n`])),
  });
};

// The registry serves the programs named http and admin of every package here.
export const buildSpecResolvedPackage = (
  root: LockedRegistryVersion,
  dependencies: LockedRegistryVersion[],
): ResolvedPackage =>
{
  return {
    name: root.name,
    owner: scopeSchema.parse('acme'),
    version: buildSpecPackageVersion({
      name: root.name,
      version: root.version,
      integrity: root.integrity,
      publishedAt: '2025-12-01T00:00:00.000Z',
    }),
    dependencies: dependencies,
    programSet: programSetSchema.parse({
      dependencies: Object.fromEntries(dependencies.map((version) => [version.name, version.version])),
      programs: [buildSpecServedProgram({ name: 'admin' }), buildSpecServedProgram({ name: 'http' })],
    }),
    provedWith: specCompiler,
    passedOver: [],
    youngVersions: [],
  };
};

// acme__http is a program itself, holds the program admin beside it, and needs json, which needs text.
export const serveSpecHttp = (): ResolvedPackage =>
{
  const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/lib.rt' });
  const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt', dependencies: { text: '^1.0.0' } });
  const http = serveSpecVersion({
    name: 'acme__http',
    rootFilePath: 'src/main.rt',
    dependencies: { json: '^1.0.0' },
    programNames: ['admin'],
  });

  return buildSpecResolvedPackage(http, [json, text]);
};

// The saved answers of the registry, and the record of each project an install links.
const keptFolderNames = ['.registry', '.projects'];

// What a run left in the package store beside the packages and what the store keeps.
export const listLeftWorkFolders = async (store: PackageStore): Promise<string[]> =>
{
  const names = await readdir(store.rootFolderPath);

  return names.filter((name) => name.startsWith('.') && !keptFolderNames.includes(name));
};
