import type { RegistryClient } from '@rattlebell/contract/client';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { PackageSource } from './package-source.ts';
import type { RegistryObjectLoad } from './platform-check-storage.ts';

import { formatCompilerKey } from '@rattlebell/contract/compilers';

// Reads the check and the packages through one group of routes of the registry, the public one or that for members.
export const createRoutePackageSource = (params: {
  routes: Pick<RegistryClient['packages'], 'getCheckRun' | 'getPackageDocument'>;
  loadTarball: (name: PackageName, version: Version) => Promise<RegistryObjectLoad>;
}): PackageSource =>
{
  return {
    loadCheckRun: (identity) =>
    {
      return params.routes.getCheckRun({
        name: identity.name,
        version: identity.version,
        compiler: formatCompilerKey(identity.compiler),
      });
    },
    loadPackage: async (name) =>
    {
      const document = await params.routes.getPackageDocument({ name: name });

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
            return params.loadTarball(name, version);
          },
        },
      };
    },
  };
};
