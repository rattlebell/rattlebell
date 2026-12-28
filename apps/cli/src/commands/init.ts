import { basename, join } from 'node:path';

import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { MANIFEST_FILE_NAME, projectManifestSchema } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, parsePackageName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { loadManifest, saveManifest } from '../lib/project.ts';
import { buildNext, buildStatus, parseProse } from '../output/blocks.ts';
import { buildDefaultManifestFields } from '../resolve/new-manifest.ts';
import { buildRunToolchainLoader, loadNewestPin } from './toolchain-entry.ts';

type CreatedPackage = {
  manifestPath: string;
  name: PackageName;
  version: Version;
};

type InitResultPinned = CreatedPackage & {
  rattle: CompilerPin;
  pinError: null;
};

type InitResultUnpinned = CreatedPackage & {
  rattle: null;
  // Why the registry named no release.
  pinError: BellError;
};

export type InitResult = InitResultPinned | InitResultUnpinned;

// Any file at the path counts, also one that does not parse, so bell init never overwrites one.
const findManifestExistsError = async (folderPath: string): Promise<BellError | null> =>
{
  const existing = await loadManifest(folderPath);

  if (!existing.success && existing.error.code === 'manifest-not-found')
  {
    return null;
  }

  const manifestPath = join(folderPath, MANIFEST_FILE_NAME);

  return {
    code: 'manifest-exists',
    message: `${manifestPath} already exists.`,
    fix:
      `Edit the existing ${manifestPath} instead of running bell init, or delete it first if a fresh manifest is wanted.`,
  };
};

export const initCommand: Command<'init', InitResult> = {
  run: async (input, context) =>
  {
    void input;

    const existsError = await findManifestExistsError(context.cwd);

    if (existsError !== null)
    {
      return { success: false, error: existsError };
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

    const pin = await loadNewestPin(buildRunToolchainLoader(context));
    // A person may have written the file while the registry answered.
    const existsErrorNow = await findManifestExistsError(context.cwd);

    if (existsErrorNow !== null)
    {
      return { success: false, error: existsErrorNow };
    }

    const manifest = projectManifestSchema.parse({
      name: name.value,
      ...buildDefaultManifestFields(name.value),
      license: 'MIT',
      rattle: pin.success ? pin.value : null,
    });
    const saved = await saveManifest({ folderPath: context.cwd, manifest: manifest });

    if (!saved.success)
    {
      return saved;
    }

    const created: CreatedPackage = {
      manifestPath: join(context.cwd, MANIFEST_FILE_NAME),
      name: manifest.name,
      version: manifest.version,
    };

    return {
      success: true,
      value: pin.success
        ? { ...created, rattle: pin.value, pinError: null }
        : { ...created, rattle: null, pinError: pin.error },
    };
  },
  blocks: (result) =>
  {
    const label = `${formatPackageDisplayName(result.name)} ${result.version}`;
    const title = `Created ${MANIFEST_FILE_NAME} for ${label}`;

    if (result.pinError !== null)
    {
      return [
        buildStatus({ state: 'done', title: title }),
        buildStatus({
          state: 'attention',
          title: 'It pins no Rattle compiler yet',
          lines: [result.pinError.message, parseProse('Run `bell toolchain install` later to set the pin')],
        }),
      ];
    }

    return [
      buildStatus({ state: 'done', title: title, lines: [`Compiler ${result.rattle}`] }),
      buildNext(
        { command: 'add <name>', text: 'add a dependency' },
        { command: 'install', text: 'write the lockfile, also without a dependency' },
      ),
    ];
  },
};
