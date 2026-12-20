import { basename, join } from 'node:path';

import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { MANIFEST_FILE_NAME, manifestSchema } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, parsePackageName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { loadManifest, saveManifest } from '../lib/project.ts';

export type InitResult = {
  manifestPath: string;
  name: PackageName;
  version: Version;
};

export const initCommand: Command<'init', InitResult> = {
  run: async (input, context) =>
  {
    void input;

    const manifestPath = join(context.cwd, MANIFEST_FILE_NAME);
    // Any file at the path counts, also one that does not parse, so bell init never overwrites one.
    const existing = await loadManifest(context.cwd);

    if (existing.success || existing.error.code !== 'manifest-not-found')
    {
      return {
        success: false,
        error: {
          code: 'manifest-exists',
          message: `${manifestPath} already exists.`,
          fix:
            `Edit the existing ${manifestPath} instead of running bell init, or delete it first if a fresh manifest is wanted.`,
        },
      };
    }

    const name = parsePackageName(basename(context.cwd));

    if (!name.success)
    {
      return {
        success: false,
        error: {
          code: name.error.code,
          message: name.error.message,
          fix:
            `bell init names the package after its folder. Rename the folder ${context.cwd} to a valid crate name (lower-case letters and digits in segments joined by single underscores, such as my_thing) and run bell init again, or write ${MANIFEST_FILE_NAME} by hand.`,
        },
      };
    }

    const manifest = manifestSchema.parse({
      name: name.value,
      version: '0.1.0',
      description: `The package ${formatPackageDisplayName(name.value)}.`,
      license: 'MIT',
    });
    const saved = await saveManifest({ folderPath: context.cwd, manifest: manifest });

    if (!saved.success)
    {
      return saved;
    }

    return { success: true, value: { manifestPath: manifestPath, name: manifest.name, version: manifest.version } };
  },
  text: (result) =>
  {
    return `Created ${result.manifestPath} for ${formatPackageDisplayName(result.name)} ${result.version}.`;
  },
};
