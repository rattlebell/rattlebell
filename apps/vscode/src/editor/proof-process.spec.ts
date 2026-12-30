import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import {
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { describe, expect, it } from 'vitest';

import { callBellProof } from './proof-process.ts';

const compiler = buildSpecFoundationCompiler();
const provenance = {
  proofSystem: { name: 'cargo-rattle', methodVersion: 3 },
  compilerIntegrity: SPEC_COMPILER_INTEGRITY,
  buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
  proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
  bellVersion: '0.15.0',
};
const answer = { state: 'refused', cause: { kind: 'source-rejected', message: 'no main', place: null } };
const packages = [{ name: 'app', version: '1.0.0', answer: answer }];
const check = { packages: packages, compiler: compiler, provenance: provenance };

const prepare = async (result: unknown, status: number) =>
{
  const folderPath = await createTemporaryFolder();
  const programFolder = await createSpecProgram(
    'my bell',
    `printf '%s\\n' "$@" > arguments
echo '${JSON.stringify({ ok: true, result: result })}'
exit ${status}
`,
  );

  return {
    bellPath: join(programFolder, 'my bell'),
    folderPath: folderPath,
    registryOrigin: 'https://registry.example',
    signal: new AbortController().signal,
  };
};

describe('callBellProof', () =>
{
  it.each([
    { command: 'check' as const, result: check, status: 2 },
    { command: 'prove' as const, result: { packages: packages }, status: 1 },
  ])('reads bell $command offline even on a rejection', async ({ command, result, status }) =>
  {
    const params = await prepare(result, status);

    expect(await callBellProof(params, command)).toEqual(result);
    expect(await readFile(join(params.folderPath, 'arguments'), 'utf8')).toBe(
      [command, '--json', '--offline', '--registry', params.registryOrigin, ''].join('\n'),
    );
  });

  it('keeps a failed check distinct from an attempt and requires its provenance', async () =>
  {
    await expect(callBellProof(await prepare(check, 1), 'check')).rejects.toThrow('disagrees');
    await expect(callBellProof(await prepare({ packages: packages }, 2), 'check')).rejects.toThrow('readable result');
    await expect(callBellProof(await prepare({ packages: packages }, 2), 'prove')).rejects.toThrow('disagrees');
  });
});
