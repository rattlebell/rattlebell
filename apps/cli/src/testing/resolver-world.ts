import type { BellError } from '@rattlebell/contract/errors';
import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { PackageName } from '@rattlebell/contract/names';
import type { PackageDocument } from '@rattlebell/contract/package-document';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { getDirectDependencies } from '@rattlebell/contract/manifest';
import { buildSpecProjectManifest } from '@rattlebell/contract/manifest.fixtures';
import { listPackageNames } from '@rattlebell/contract/names';
import { SPEC_NOW } from '@rattlebell/resolver/range-judgment.fixtures';

import type { LoadDocument, LocalPackage } from '../resolve/resolve.ts';
import type { SpecAgedVersion } from './package-documents.ts';

import { listLockedRegistryVersions } from '../lib/locked-packages.ts';
import { lockToolchains } from '../resolve/toolchain-lock.ts';
import { toSpecName } from './dependency-commands.ts';
import { buildSpecAgedPackageDocument, buildSpecIntegrity } from './package-documents.ts';

export const specDocumentError: BellError = {
  code: 'registry-unreachable',
  message: 'The registry did not answer.',
  fix: 'Run the command again.',
};

export const listSpecVersions = (...versions: string[]): { version: string; }[] =>
{
  return versions.map((version) => ({ version: version }));
};

// Of the versions of each package of the registry, by name.
export const buildSpecDocuments = (packages: Record<string, SpecAgedVersion[]>): PackageDocument[] =>
{
  return Object.entries(packages).map(([name, versions]) =>
  {
    return buildSpecAgedPackageDocument({ name: name, now: SPEC_NOW, versions: versions });
  });
};

// A package without a document does not load.
export const buildSpecDocumentLoader = (documents: PackageDocument[]): LoadDocument =>
{
  return (name) =>
  {
    const document = documents.find((candidate) => candidate.name === name);

    return Promise.resolve(
      document === undefined ? { success: false, error: specDocumentError } : { success: true, value: document },
    );
  };
};

// Of the dependencies of each path dependency, by name.
export const buildSpecLocals = (
  locals: Record<string, Record<string, string>> = {},
): Record<PackageName, LocalPackage> =>
{
  return Object.fromEntries(
    Object.entries(locals).map(([name, dependencies]) =>
    {
      return [
        toSpecName(name),
        { manifest: buildSpecProjectManifest(name, { dependencies: dependencies }), path: `../${name}` },
      ];
    }),
  );
};

// What a lock entry repeats of a version of the registry.
export type SpecPublishedVersion = {
  name: string;
  version: string;
  integrity: string;
  dependencies: Record<string, string>;
};

export const listSpecPublishedVersions = (documents: PackageDocument[]): SpecPublishedVersion[] =>
{
  return documents.flatMap((document) =>
  {
    return document.versions.map(({ version, integrity, dependencies }) =>
    {
      return { name: document.name, version: version, integrity: integrity, dependencies: dependencies };
    });
  });
};

export type SpecLockedToolchains = Partial<Pick<LockfileFormat2, 'toolchain' | 'macToolchain'>>;

// A version that published lacks takes the integrity of buildSpecIntegrity and no dependencies.
export const buildSpecVersionsLockfile = (params: {
  // The locked version of each package of the registry, by name.
  versions: Record<string, string>;
  published: SpecPublishedVersion[];
  locals: Record<PackageName, LocalPackage>;
  toolchains: SpecLockedToolchains;
}): LockfileFormat2 =>
{
  const registryEntries = Object.entries(params.versions).map(([name, version]): [string, object] =>
  {
    const locked = params.published.find((candidate) => candidate.name === name && candidate.version === version);

    return [name, {
      source: 'registry',
      version: version,
      integrity: locked?.integrity ?? buildSpecIntegrity(name, version),
      dependencies: Object.keys(locked?.dependencies ?? {}),
    }];
  });
  const pathEntries = Object.entries(params.locals).map(([name, local]): [string, object] =>
  {
    return [name, {
      source: 'path',
      path: local.path,
      dependencies: listPackageNames(getDirectDependencies(local.manifest)),
    }];
  });

  const graph = lockfileFormat2Schema.parse({
    formatVersion: 2,
    packages: Object.fromEntries([...registryEntries, ...pathEntries]),
  });

  return lockToolchains(graph, {
    toolchain: params.toolchains.toolchain ?? null,
    macToolchain: params.toolchains.macToolchain ?? null,
  });
};

// The locked version of each package of the registry, by name.
export const getSpecLockedVersions = (lockfile: LockfileFormat2): Record<string, string> =>
{
  return Object.fromEntries(listLockedRegistryVersions(lockfile).map(({ name, version }) => [name, version]));
};
