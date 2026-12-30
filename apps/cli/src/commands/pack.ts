import { join } from 'node:path';

import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { formatArchiveFileName } from '@rattlebell/archive/pack';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { parseOutputFolder, saveNewFile } from '../lib/new-file.ts';
import { buildNote, buildStatus, shouldShowDetail } from '../output/blocks.ts';
import { listArchiveLines } from '../output/packed-archive.ts';
import { packPublishableProject } from './publish.ts';

type PackResult = {
  name: PackageName;
  version: Version;
  fileName: string;
  filePath: string;
  // The absolute folder named by --output-dir, left out without it.
  outputDirectory?: string;
  sizeBytes: number;
  integrity: Integrity;
  entryPaths: string[];
};

export const packCommand: Command<'pack', PackResult> = {
  run: async (input, context) =>
  {
    const output = parseOutputFolder('pack', context.cwd, input.options['output-dir']);

    if (!output.success)
    {
      return output;
    }

    const packed = await packPublishableProject({ cwd: context.cwd, report: context.report });

    if (!packed.success)
    {
      return packed;
    }

    const name = packed.value.manifest.name;
    const version = packed.value.manifest.version;
    const fileName = formatArchiveFileName(name, version);
    const filePath = join(output.value ?? context.cwd, fileName);

    const placed = await saveNewFile({
      filePath: filePath,
      createParent: output.value !== null,
      content: packed.value.bytes,
      isReplacing: input.options.overwrite,
      exists: {
        code: 'tarball-exists',
        commandText: 'bell pack',
        fix:
          `Delete or move ${filePath}, or raise the version in rattlebell.json for a new build, then run the command again. To replace the file, add --overwrite to the same command.`,
      },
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
        ...(output.value === null ? {} : { outputDirectory: output.value }),
        sizeBytes: packed.value.bytes.length,
        integrity: packed.value.integrity,
        entryPaths: packed.value.entryPaths,
      },
    };
  },
  blocks: (result, reader) =>
  {
    return [
      buildStatus({
        state: 'done',
        title: `Packed ${formatPackageVersionDisplayName(result.name, result.version)}`,
        lines: listArchiveLines({
          ...result,
          fileName: result.outputDirectory === undefined ? result.fileName : toOneLine(result.filePath),
        }),
        body: shouldShowDetail(reader) ? [buildNote(...result.entryPaths)] : [],
      }),
    ];
  },
};
