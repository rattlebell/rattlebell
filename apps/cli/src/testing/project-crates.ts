import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { manifestSchema } from '@rattlebell/contract/manifest';

export const SPEC_INTEGRITY = `sha256-${'A'.repeat(43)}=`;

const SPEC_CRATE_VERSION = '1.0.0';

export const buildSpecCrateManifest = (params: {
  name: string;
  version?: string;
  root?: string;
  dependencies?: Record<string, unknown>;
}): Manifest =>
{
  return manifestSchema.parse({
    name: params.name,
    version: params.version ?? SPEC_CRATE_VERSION,
    description: 'A crate of the spec.',
    license: 'MIT',
    root: params.root,
    dependencies: params.dependencies,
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
