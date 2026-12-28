import { basename, join } from 'node:path';

import type { CompilerPin } from '@rattlebell/contract/compilers';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { MANIFEST_FILE_NAME, projectManifestSchema } from '@rattlebell/contract/manifest';
import { formatPackageDisplayName, parsePackageName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { ImportedManifest, ImportReport } from '../manifest-import/import-draft.ts';

import { buildInvalidArgumentsError } from '../command.ts';
import { loadManifest, saveManifest } from '../lib/project.ts';
import { importManifest } from '../manifest-import/import-manifest.ts';
import { buildNext, buildStatus, parseProse } from '../output/blocks.ts';
import { listImportBlocks } from '../output/import-report.ts';
import { buildDefaultManifestFields } from '../resolve/new-manifest.ts';
import { buildRunToolchainLoader, loadNewestPin } from './toolchain-entry.ts';

type CreatedPackage = {
  manifestPath: string;
  name: PackageName;
  version: Version;
  // What --from read and what it left to decide; null without --from.
  imported: ImportReport | null;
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

const findArgumentsError = (isImport: boolean, positionals: string[]): BellError | null =>
{
  const command = { name: 'init', description: commandCatalogue.init };

  if (!isImport && positionals.length > 0)
  {
    return buildInvalidArgumentsError(
      command,
      `bell init takes a file only behind --from, but got: ${positionals.join(' ')}.`,
    );
  }

  return positionals.length > 1
    ? buildInvalidArgumentsError(command, `bell init --from reads one file, but got: ${positionals.join(' ')}.`)
    : null;
};

type NewManifest = {
  fields: Partial<ProjectManifest>;
  imported: ImportReport | null;
};

// The fields of a package named after its folder.
const buildFolderManifest = (folderPath: string): BellResult<NewManifest> =>
{
  const name = parsePackageName(basename(folderPath));

  if (!name.success)
  {
    return {
      success: false,
      error: {
        code: name.error.code,
        message: name.error.message,
        fix:
          `bell init names the package after its folder. Rename the folder ${folderPath} to a valid crate name (lower-case letters and digits in segments joined by single underscores, such as my_thing) and run bell init again, or write ${MANIFEST_FILE_NAME} by hand.`,
      },
    };
  }

  return {
    success: true,
    value: {
      fields: { name: name.value, ...buildDefaultManifestFields(name.value), license: 'MIT' },
      imported: null,
    },
  };
};

const loadImportedManifest = async (context: CommandContext, from: string | null): Promise<BellResult<NewManifest>> =>
{
  const imported: BellResult<ImportedManifest> = await importManifest({ context: context, from: from });

  return imported.success
    ? { success: true, value: { fields: imported.value.fields, imported: imported.value.report } }
    : imported;
};

export const initCommand: Command<'init', InitResult> = {
  run: async (input, context) =>
  {
    const argumentsError = findArgumentsError(input.options.from, input.positionals);

    if (argumentsError !== null)
    {
      return { success: false, error: argumentsError };
    }

    const existsError = await findManifestExistsError(context.cwd);

    if (existsError !== null)
    {
      return { success: false, error: existsError };
    }

    const draft = input.options.from
      ? await loadImportedManifest(context, input.positionals[0] ?? null)
      : buildFolderManifest(context.cwd);

    if (!draft.success)
    {
      return draft;
    }

    const pin = await loadNewestPin(buildRunToolchainLoader(context));
    // A person may have written the file while the registry answered.
    const existsErrorNow = await findManifestExistsError(context.cwd);

    if (existsErrorNow !== null)
    {
      return { success: false, error: existsErrorNow };
    }

    const manifest = projectManifestSchema.parse({
      ...draft.value.fields,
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
      imported: draft.value.imported,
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
    const importBlocks = result.imported === null ? [] : listImportBlocks(result.imported);

    if (result.pinError !== null)
    {
      return [
        buildStatus({ state: 'done', title: title }),
        ...importBlocks,
        buildStatus({
          state: 'attention',
          title: 'It pins no Rattle compiler yet',
          lines: [result.pinError.message, parseProse('Run `bell toolchain install` later to set the pin')],
        }),
      ];
    }

    return [
      buildStatus({ state: 'done', title: title, lines: [`Compiler ${result.rattle}`] }),
      ...importBlocks,
      buildNext(
        { command: 'add <name>', text: 'add a dependency' },
        { command: 'install', text: 'write the lockfile, also without a dependency' },
      ),
    ];
  },
};
