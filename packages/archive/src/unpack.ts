import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { extract } from 'tar';

import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { ArchiveCompression } from './decompress.ts';
import type { ArchiveRefusal, ArchiveRules } from './rules.ts';

import { createArchiveDecompressor } from './decompress.ts';
import { gatherArchiveBytes, readArchiveEntries } from './inspect.ts';
import { buildArchiveRefusalError } from './rules.ts';

const EXTRACTED_ENTRY_TYPES = ['File', 'OldFile', 'ContiguousFile', 'Directory'];

const buildWriteFailure = (cause: string): BellError =>
{
  return {
    code: 'internal',
    message: `Writing the unpacked archive failed: ${cause}.`,
    fix:
      'Make sure the target folder is writable and the disk has space, then run the same command again; if it keeps failing, report the command and this message to the maintainers of rattlebell.',
  };
};

const toErrorMessage = (error: unknown): string =>
{
  return error instanceof Error ? error.message : String(error);
};

// The answer of mkdir, the first folder it created, or null for a target that stood empty before; a non-empty target
// or a file answers its refusal.
const prepareTargetFolder = async (
  targetFolderPath: string,
): Promise<BellResult<{ createdFolderPath: string | null; }>> =>
{
  const targetStats = await stat(targetFolderPath).catch(() => null);

  if (targetStats === null)
  {
    const createdFolderPath = await mkdir(targetFolderPath, { recursive: true });

    return { success: true, value: { createdFolderPath: createdFolderPath ?? null } };
  }

  if (targetStats.isDirectory() && (await readdir(targetFolderPath)).length === 0)
  {
    return { success: true, value: { createdFolderPath: null } };
  }

  return {
    success: false,
    error: {
      code: 'unpack-target-not-empty',
      message: `The target ${targetFolderPath} of the unpack is not an empty folder.`,
      fix:
        `Remove or empty ${targetFolderPath}, or choose a target folder that does not exist yet, then run the same command again.`,
    },
  };
};

const removeWrittenEntries = async (params: {
  targetFolderPath: string;
  createdFolderPath: string | null;
}): Promise<void> =>
{
  if (params.createdFolderPath !== null)
  {
    await rm(params.createdFolderPath, { recursive: true, force: true });

    return;
  }

  const names = await readdir(params.targetFolderPath);

  for (const name of names)
  {
    await rm(path.join(params.targetFolderPath, name), { recursive: true, force: true });
  }
};

const extractArchiveBytes = (params: {
  bytes: Buffer;
  targetFolderPath: string;
  compression: ArchiveCompression;
}): Promise<void> =>
{
  return new Promise((resolve, reject) =>
  {
    const decompressor = createArchiveDecompressor(params.compression);
    const extraction = extract({
      cwd: params.targetFolderPath,
      strict: true,
      preservePaths: false,
      preserveOwner: false,
      fmode: 0o644,
      dmode: 0o755,
      processUmask: 0o022,
      umask: 0o022,
      filter: (_, entry) => 'type' in entry && EXTRACTED_ENTRY_TYPES.includes(entry.type),
    });
    // As in walkArchive: the parser keeps every byte after the end-of-archive marker in one growing buffer, so the
    // decompressor stops there.
    extraction.on('eof', () =>
    {
      decompressor.unpipe(extraction);
      decompressor.destroy();
      extraction.end();
    });
    decompressor.on('error', reject);
    extraction.on('error', reject);
    extraction.on('close', () =>
    {
      resolve();
    });
    decompressor.pipe(extraction);
    decompressor.end(params.bytes);
  });
};

export const unpackArchive = async (params: {
  stream: Readable;
  targetFolderPath: string;
  expectedIntegrity: Integrity;
  rules: ArchiveRules;
}): Promise<BellResult<null>> =>
{
  const gathered = await gatherArchiveBytes(params.stream, params.rules);

  if (!gathered.success)
  {
    return gathered;
  }

  if (gathered.value.integrity !== params.expectedIntegrity)
  {
    const refusal: ArchiveRefusal = {
      kind: 'integrity-mismatch',
      actualIntegrity: gathered.value.integrity,
      expectedIntegrity: params.expectedIntegrity,
    };

    return { success: false, error: buildArchiveRefusalError(refusal, params.rules) };
  }

  const contents = await readArchiveEntries(Readable.from([gathered.value.bytes]), params.rules);

  if (!contents.success)
  {
    return contents;
  }

  const prepared = await prepareTargetFolder(params.targetFolderPath).catch((error: unknown) =>
  {
    return { success: false, error: buildWriteFailure(toErrorMessage(error)) } as const;
  });

  if (!prepared.success)
  {
    return prepared;
  }

  try
  {
    await extractArchiveBytes({
      bytes: gathered.value.bytes,
      targetFolderPath: params.targetFolderPath,
      compression: params.rules.compression,
    });
  }
  catch (error)
  {
    await removeWrittenEntries({
      targetFolderPath: params.targetFolderPath,
      createdFolderPath: prepared.value.createdFolderPath,
    });

    return { success: false, error: buildWriteFailure(toErrorMessage(error)) };
  }

  return { success: true, value: null };
};
