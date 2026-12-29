import type { RegistryClient } from '@rattlebell/contract/client';

import type { PackageSource } from './package-source.ts';
import type { PlatformCheckStorage } from './platform-check-storage.ts';

import { formatCompilerKey } from '@rattlebell/contract/compilers';
import { buildTarballKey } from '@rattlebell/contract/registry-layout';

// Reads what everybody may read: the public routes of the registry, and each tarball from its bucket.
export const createPublicPackageSource = (params: {
  registryClient: RegistryClient;
  storage: Pick<PlatformCheckStorage, 'loadRegistryObject'>;
  // An abort ends the load of a tarball and its body.
  signal: AbortSignal;
}): PackageSource =>
{
  return {
    loadCheckRun: (identity) =>
    {
      return params.registryClient.packages.getCheckRun({
        name: identity.name,
        version: identity.version,
        compiler: formatCompilerKey(identity.compiler),
      });
    },
    loadPackage: async (name) =>
    {
      const document = await params.registryClient.packages.getPackageDocument({ name: name });

      if (!document.success)
      {
        return document;
      }

      return {
        success: true,
        value: {
          document: document.value,
          loadTarball: (version) =>
          {
            return params.storage.loadRegistryObject(buildTarballKey(name, version), params.signal);
          },
        },
      };
    },
  };
};
