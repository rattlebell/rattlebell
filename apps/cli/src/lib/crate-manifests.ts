import type { BellResult } from '@rattlebell/contract/errors';
import type { Lockfile } from '@rattlebell/contract/lockfile';
import type { Manifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';

import { listSortedPackageNames } from '@rattlebell/contract/names';

import type { CompilerCommandText } from '../toolchain/host.ts';

import { buildCrateLinkFolderPath } from '../resolve/build-plan.ts';
import { loadManifest } from './project.ts';

// The manifest of each crate the lockfile locks, read through its link in the project; commandText is the command its
// fix runs again.
export const loadCrateManifests = async (params: {
  projectFolderPath: string;
  lockfile: Lockfile;
  commandText: CompilerCommandText;
}): Promise<BellResult<Record<PackageName, Manifest>>> =>
{
  const crateManifests: Record<PackageName, Manifest> = {};

  for (const name of listSortedPackageNames(params.lockfile.packages))
  {
    const linkFolderPath = buildCrateLinkFolderPath(params.projectFolderPath, name);
    const manifest = await loadManifest(linkFolderPath);

    if (!manifest.success && manifest.error.code === 'manifest-not-found')
    {
      return {
        success: false,
        error: {
          code: 'not-installed',
          message: `The crate ${name} is not installed: its link ${linkFolderPath} holds no rattlebell.json.`,
          fix: `Run \`bell install\` in ${params.projectFolderPath}, then run \`${params.commandText}\` again.`,
        },
      };
    }

    if (!manifest.success)
    {
      return manifest;
    }

    crateManifests[name] = manifest.value;
  }

  return { success: true, value: crateManifests };
};
