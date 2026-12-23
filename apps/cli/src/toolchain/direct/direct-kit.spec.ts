import { beforeEach, describe, expect, it } from 'vitest';

import type { DirectRecipe } from '../../resolve/direct/recipe.ts';

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildFileEntryBlocks } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { TOOLCHAIN_COMPILER_PATH } from '@rattlebell/archive/toolchain-rules';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { computeTreeDigest, loadDirectKit } from './direct-kit.ts';

const recipe: DirectRecipe = {
  logic: [],
  linuxLogic: [],
  libraryCrates: [{ name: 'core', dependencyNames: [] }],
  treeSha256: '',
};
const proofKitIntegrity = computeIntegrity(Buffer.from('kit'));

// A kit that prepares well needs the real compiler; check-routes.spec.ts has it.
describe('loadDirectKit', () =>
{
  let treeFolderPath: string;
  let kitsFolderPath: string;
  let treeSha256: string;

  beforeEach(async () =>
  {
    treeFolderPath = await createTemporaryFolder();
    kitsFolderPath = await createTemporaryFolder();
    await mkdir(join(treeFolderPath, 'build', 'checked'), { recursive: true });
    await mkdir(join(treeFolderPath, 'library', 'core', 'src'), { recursive: true });
    await writeFile(join(treeFolderPath, TOOLCHAIN_COMPILER_PATH), 'compiler');
    await writeFile(join(treeFolderPath, 'library', 'core', 'src', 'lib.rt'), 'pub fn one() {}');
    treeSha256 = await computeTreeDigest(recipe, treeFolderPath);
  });

  const writeSpecRecord = async (name: string, key: string, filePaths: string[] = []): Promise<void> =>
  {
    // A tar ends with two empty blocks.
    const blocks = [
      ...filePaths.flatMap((path) => buildFileEntryBlocks({ path: path, body: Buffer.from(path) })),
      ...buildFileEntryBlocks({ path: 'key', body: Buffer.from(key) }),
      Buffer.alloc(1024),
    ];

    await writeFile(join(treeFolderPath, 'build', 'checked', name), Buffer.concat(blocks));
  };

  const loadSpecFault = async (): Promise<string> =>
  {
    const kit = await loadDirectKit({
      recipe: { ...recipe, treeSha256: treeSha256 },
      treeFolderPath: treeFolderPath,
      proofKitIntegrity: proofKitIntegrity,
      kitsFolderPath: kitsFolderPath,
      reportPreparation: () =>
      {
        // No case here reads the report.
      },
    });

    return kit.success ? '' : kit.error.message;
  };

  it('refuses a damaged record and leaves no kit that a later check would take', async () =>
  {
    await writeSpecRecord('abc.tar', 'abd');

    expect(await loadSpecFault()).toContain('its record abc.tar is damaged');
    expect(await readdir(kitsFolderPath)).toEqual([]);
  });

  // Bazel looks for a recorded result under a hash of its inputs, so it finds none once one of them changed.
  it.each(['library/core/src/lib.rt', TOOLCHAIN_COMPILER_PATH])(
    'refuses a proof kit in which %s changed',
    async (path) =>
    {
      await writeFile(join(treeFolderPath, path), 'changed');

      expect(await loadSpecFault()).toContain('its files are not those this bell knows');
    },
  );

  it('refuses a proof kit without the record of a step no project reads, such as the typing', async () =>
  {
    const extensions = [
      'contracts',
      'contracts.layouts',
      'contracts.below',
      'contracts.records',
      'theorem',
      'tests.theorem',
    ];

    await writeSpecRecord('abc.tar', 'abc', extensions.map((extension) => `library/core/core.${extension}`));

    expect(await loadSpecFault()).toContain('it records no library/core/core.typing');
  });

  it('refuses a direct kit that is not as it was made', async () =>
  {
    const kitFolderPath = join(kitsFolderPath, integrityToHexDigest(proofKitIntegrity));

    await mkdir(kitFolderPath);
    await writeFile(join(kitFolderPath, 'files.json'), '[["logic.hashes",3,0]]');
    await writeFile(join(kitFolderPath, 'logic.hashes'), 'abcd');

    expect(await loadSpecFault()).toContain('has changed since');
  });

  it('refuses a proof kit that records no proofs of a library crate', async () =>
  {
    await writeSpecRecord('abc.tar', 'abc');

    expect(await loadSpecFault()).toContain('it records no library/core/core.contracts');
    expect(await readdir(kitsFolderPath)).toEqual([]);
  });
});
