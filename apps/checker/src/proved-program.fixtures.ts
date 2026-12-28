import type { Result } from '@rattlebell/contract/errors';

import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';

import { loadProvedProgram } from './proved-program.ts';

export const programBytes = Buffer.from('the bytes of a program');

export const ownUid = process.getuid?.() ?? 0;

// Leaves what stands at the path of the program, and loads it as the one the proof of programBytes is of. It runs
// within a test, which removes the temporary folder.
export const loadSpecProgram = async (
  leave: (filePath: string, folderPath: string) => Promise<unknown>,
  ownerUid = ownUid,
): Promise<Result<Buffer, string>> =>
{
  const folderPath = await createTemporaryFolder();
  const filePath = join(folderPath, 'serve');

  await leave(filePath, folderPath);

  return loadProvedProgram({ filePath: filePath, ownerUid: ownerUid, integrity: computeIntegrity(programBytes) });
};
