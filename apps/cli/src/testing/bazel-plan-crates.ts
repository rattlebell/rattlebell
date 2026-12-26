import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { lockfileSchema } from '@rattlebell/contract/lockfile';
import { manifestSchema } from '@rattlebell/contract/manifest';

export const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;

export const SPEC_OTHER_INTEGRITY = `sha256-${'B'.repeat(42)}A=`;

const SPEC_CRATE_VERSION = '1.0.0';

export const buildSpecCrateManifest = (params: {
  name: string;
  version?: string;
  root?: string;
  dependencies?: Record<string, unknown>;
  unsafeDependencies?: Record<string, unknown>;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: params.version ?? SPEC_CRATE_VERSION,
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
    unsafeDependencies: params.unsafeDependencies,
  });
};

export const buildSpecCrateManifestRecord = (manifests: Manifest[]): Record<PackageName, Manifest> =>
{
  return Object.fromEntries(manifests.map((manifest) => [manifest.name, manifest]));
};

// A lock entry in the input form of the lockfile schema.
export const buildSpecRegistryEntry = (dependencies: string[]): Record<string, unknown> =>
{
  return { source: 'registry', version: SPEC_CRATE_VERSION, integrity: SPEC_INTEGRITY, dependencies: dependencies };
};

// The lockfile of a project app with a pinned toolchain; geometryEntry is in the schema's input form.
export const buildSpecAppLockfile = (geometryEntry: Record<string, unknown>): Lockfile =>
{
  return lockfileSchema.parse({
    formatVersion: 1,
    toolchain: { rattle: 'a'.repeat(40), target: 'x86_64-linux', integrity: SPEC_INTEGRITY },
    packages: { geometry: geometryEntry },
  });
};

export const specAppLockfile: Lockfile = buildSpecAppLockfile(buildSpecRegistryEntry([]));
