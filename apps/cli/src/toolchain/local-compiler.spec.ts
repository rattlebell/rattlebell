import { chmod } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { loadLocalCompiler } from './local-compiler.ts';

const linuxProgramBytes = Buffer.from('7f454c4602010100', 'hex');

describe('loadLocalCompiler', () =>
{
  it('answers the compiler the folder says it is', async () =>
  {
    const folderPath = await createSpecLocalCompiler();

    expect(getSpecValue(await loadLocalCompiler(folderPath))).toEqual({
      compiler: {
        distribution: 'rattle-foundation',
        version: '0.1.0-ci',
        commit: SPEC_LOCAL_COMMIT,
        target: 'aarch64-darwin',
      },
      folderPath: folderPath,
      integrities: null,
    });
  });

  it.each([
    // The archive of the proof checker alone, which the Foundation releases for a Mac too, holds no compiler.
    { title: 'without a compiler', files: { rattle: null }, fault: 'it holds no file rattle' },
    {
      title: 'without the library the compiler loads',
      files: { 'libantt_facade.dylib': null },
      fault: 'it holds no file libantt_facade.dylib',
    },
    {
      title: 'with the library of x86-64 Linux',
      files: { 'library/std/src/lib.rt': null, 'std/std.rti': '' },
      fault: 'it holds no file library/std/src/lib.rt',
    },
    {
      title: 'with a compiler for x86-64 Linux',
      files: { rattle: linuxProgramBytes },
      fault: 'its rattle is no program for macOS on Apple silicon',
    },
    {
      title: 'with an arm64 library in place of the compiler',
      files: { rattle: Buffer.from('cffaedfe0c0000010000000006000000', 'hex') },
      fault: 'its rattle is no program for macOS on Apple silicon',
    },
    {
      title: 'with a truncated Mach-O header',
      files: { rattle: Buffer.from('cffaedfe0c000001', 'hex') },
      fault: 'its rattle is no program for macOS on Apple silicon',
    },
    {
      title: 'with an empty compiler',
      files: { rattle: '' },
      fault: 'its rattle is no program for macOS on Apple silicon',
    },
    {
      title: 'without a commit',
      files: { VERSION: 'version 0.1.0-ci\nrepository https://github.com/rattle-foundation/rattle\n' },
      fault: 'its file VERSION names no version and commit of the Rattle Foundation',
    },
    {
      title: 'of another repository',
      files: { VERSION: `version 0.1.0\ncommit ${SPEC_LOCAL_COMMIT}\nrepository https://github.com/acme/rattle\n` },
      fault: 'its file VERSION names no version and commit of the Rattle Foundation',
    },
  ])('refuses a folder $title', async ({ files, fault }) =>
  {
    const folderPath = await createSpecLocalCompiler(files);

    const error = getSpecError(await loadLocalCompiler(folderPath));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toBe(
      `--compiler names ${folderPath}, which is no Rattle compiler for macOS on Apple silicon: ${fault}.`,
    );
  });

  // The owner cannot use the group's execute bit. Root can use any execute bit.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a compiler only the group can execute',
    async () =>
    {
      const folderPath = await createSpecLocalCompiler();
      await chmod(join(folderPath, 'rattle'), 0o654);

      const error = getSpecError(await loadLocalCompiler(folderPath));

      expect(error.code).toBe('invalid-request');
      expect(error.message).toContain('rattle is not executable');
    },
  );

  it('refuses a folder that is not there', async () =>
  {
    const folderPath = join(await createTemporaryFolder(), 'missing');

    expect(getSpecError(await loadLocalCompiler(folderPath)).code).toBe('invalid-request');
  });
});
