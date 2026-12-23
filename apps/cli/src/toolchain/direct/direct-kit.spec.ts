import { beforeEach, describe, expect, it } from 'vitest';

import type { DirectRecipe } from '../../resolve/direct/recipe.ts';

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildFileEntryBlocks } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';

import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { loadDirectKit } from './direct-kit.ts';

const recipe: DirectRecipe = { logic: [], linuxLogic: [], libraryCrates: [{ name: 'core', dependencyNames: [] }] };

// A kit that prepares well needs the real compiler; check-routes.spec.ts has it.
describe('loadDirectKit', () =>
{
  let treeFolderPath: string;
  let kitsFolderPath: string;

  beforeEach(async () =>
  {
    treeFolderPath = await createTemporaryFolder();
    kitsFolderPath = await createTemporaryFolder();
    await mkdir(join(treeFolderPath, 'build', 'checked'), { recursive: true });
  });

  const writeSpecRecord = async (name: string, key: string): Promise<void> =>
  {
    // A tar ends with two empty blocks.
    const blocks = [...buildFileEntryBlocks({ path: 'key', body: Buffer.from(key) }), Buffer.alloc(1024)];

    await writeFile(join(treeFolderPath, 'build', 'checked', name), Buffer.concat(blocks));
  };

  const loadSpecFault = async (): Promise<string> =>
  {
    const kit = await loadDirectKit({
      recipe: recipe,
      treeFolderPath: treeFolderPath,
      proofKitIntegrity: computeIntegrity(Buffer.from('kit')),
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

  it('refuses a proof kit that records no proofs of a library crate', async () =>
  {
    await writeSpecRecord('abc.tar', 'abc');

    expect(await loadSpecFault()).toContain('it records no library/core/core.contracts');
    expect(await readdir(kitsFolderPath)).toEqual([]);
  });
});
