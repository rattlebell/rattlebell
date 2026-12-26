import { join } from 'node:path';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { formatArchiveFileName } from '@rattlebell/archive/pack';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { createFileWhole, replaceFileWhole } from '../lib/file-system.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { listArchiveLines } from '../output/packed-archive.ts';
import { packPublishableProject } from './publish.ts';

type PackResult = {
  name: PackageName;
  version: Version;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  integrity: Integrity;
  entryPaths: string[];
};

const buildTarballExistsError = (filePath: string): BellError =>
{
  return {
    code: 'tarball-exists',
    message: `${filePath} already exists, and bell pack never replaces a file unasked.`,
    fix:
      `Delete or move ${filePath}, or raise the version in rattlebell.json for a new build, then run \`bell pack\` again. To replace the file, run \`bell pack --overwrite\`.`,
  };
};

const placeTarball = async (params: {
  filePath: string;
  bytes: Uint8Array;
  overwrite: boolean;
}): Promise<BellResult<null>> =>
{
  if (params.overwrite)
  {
    return replaceFileWhole({ filePath: params.filePath, content: params.bytes });
  }

  const created = await createFileWhole({ filePath: params.filePath, content: params.bytes });

  if (!created.success)
  {
    return created;
  }

  if (created.value === 'exists')
  {
    return { success: false, error: buildTarballExistsError(params.filePath) };
  }

  return { success: true, value: null };
};

export const packCommand: Command<'pack', PackResult> = {
  run: async (input, context) =>
  {
    const packed = await packPublishableProject({ cwd: context.cwd, report: context.report });

    if (!packed.success)
    {
      return packed;
    }

    const name = packed.value.manifest.name;
    const version = packed.value.manifest.version;
    const fileName = formatArchiveFileName(name, version);
    const filePath = join(context.cwd, fileName);

    const placed = await placeTarball({
      filePath: filePath,
      bytes: packed.value.bytes,
      overwrite: input.options.overwrite,
    });

    if (!placed.success)
    {
      return placed;
    }

    return {
      success: true,
      value: {
        name: name,
        version: version,
        fileName: fileName,
        filePath: filePath,
        sizeBytes: packed.value.bytes.length,
        integrity: packed.value.integrity,
        entryPaths: packed.value.entryPaths,
      },
    };
  },
  blocks: (result, reader) =>
  {
    const listsFiles = reader.isVerbose || reader.form === 'plain';

    return [
      buildStatus({
        state: 'done',
        title: `Packed ${formatPackageVersionDisplayName(result.name, result.version)}`,
        lines: listArchiveLines(result),
        body: listsFiles ? [buildNote(...result.entryPaths)] : [],
      }),
    ];
  },
};
