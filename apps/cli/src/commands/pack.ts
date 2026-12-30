import { basename, join, resolve } from 'node:path';

import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { formatArchiveFileName } from '@rattlebell/archive/pack';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command } from '../command.ts';

import { refuseArguments } from '../command.ts';
import { loadFileIntegrity } from '../lib/file-integrity.ts';
import { loadEntryStats } from '../lib/file-system.ts';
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
  verification?: { matches: boolean; fileIntegrity: Integrity; };
  // Everything below describes the current package, even when the file differs.
  sizeBytes: number;
  integrity: Integrity;
  entryPaths: string[];
};

const readTarballIntegrity = async (filePath: string): Promise<BellResult<Integrity>> =>
{
  const entry = await loadEntryStats(filePath);

  if (!entry.success)
  {
    return entry;
  }

  if (entry.value?.isFile() !== true)
  {
    return refuseArguments('pack', `--verify needs an existing regular file, but got ${filePath}.`);
  }

  return loadFileIntegrity(filePath, 'read the tarball');
};

export const packCommand: Command<'pack', PackResult> = {
  run: async (input, context) =>
  {
    const { verify, overwrite } = input.options;

    if (verify === '')
    {
      return refuseArguments('pack', '--verify needs the path of a file.');
    }

    if (verify !== null && (overwrite || input.options['output-dir'] !== null))
    {
      return refuseArguments('pack', '--verify writes no file. Leave out --overwrite and --output-dir.');
    }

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

    const { manifest, bytes, integrity, entryPaths } = packed.value;
    const { name, version } = manifest;
    const facts = {
      name: name,
      version: version,
      sizeBytes: bytes.length,
      integrity: integrity,
      entryPaths: entryPaths,
    };

    if (verify !== null)
    {
      const filePath = resolve(context.cwd, verify);
      const file = await readTarballIntegrity(filePath);

      if (!file.success)
      {
        return file;
      }

      return {
        success: true,
        value: {
          ...facts,
          filePath: filePath,
          fileName: basename(filePath),
          verification: { matches: integrity === file.value, fileIntegrity: file.value },
        },
      };
    }

    const fileName = formatArchiveFileName(name, version);
    const filePath = join(output.value ?? context.cwd, fileName);

    const placed = await saveNewFile({
      filePath: filePath,
      createParent: output.value !== null,
      content: bytes,
      isReplacing: overwrite,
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
        ...facts,
        fileName: fileName,
        filePath: filePath,
        ...(output.value === null ? {} : { outputDirectory: output.value }),
      },
    };
  },
  exitStatus: (result) => result.verification?.matches === false ? 2 : 0,
  blocks: (result, reader) =>
  {
    const name = formatPackageVersionDisplayName(result.name, result.version);
    const body = shouldShowDetail(reader) ? [buildNote(...result.entryPaths)] : [];

    if (result.verification?.matches === false)
    {
      return [
        buildStatus({
          state: 'broken',
          title: `The tarball differs from ${name}`,
          lines: [
            toOneLine(result.filePath),
            `File: ${result.verification.fileIntegrity}`,
            `Current package: ${result.integrity}`,
          ],
          body: body,
        }),
      ];
    }

    const isDefault = result.outputDirectory === undefined && result.verification === undefined;

    return [
      buildStatus({
        state: 'done',
        title: result.verification === undefined ? `Packed ${name}` : `Verified ${name}`,
        lines: listArchiveLines({ ...result, fileName: isDefault ? result.fileName : toOneLine(result.filePath) }),
        body: body,
      }),
    ];
  },
};
