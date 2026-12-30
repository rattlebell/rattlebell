import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofCrate, ProofProject } from '@rattlebell/proof-system/proof-system';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { projectRules } from '@rattlebell/proof-system/package/rules';

import { loadCratePrograms, loadSourceCrate } from '../lib/installed-packages.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { serveSpecVersion } from '../testing/resolved-packages.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { loadStoredProject } from './stored-project.ts';

// The copy of the project app, which needs json and holds the program admin and an internal crate beside its own.
const createSpecAppCopy = async (): Promise<ProofCrate> =>
{
  const folderPath = await createTemporaryFolderOfFiles({
    'src/main.rt': '// app\n',
    'bins/admin/src/main.rt': '// admin\n',
    'crates/codec/src/lib.rt': '// codec\n',
  });

  return getSpecValue(
    await loadSourceCrate({
      manifest: buildSpecCrateManifest({ name: 'app', root: 'src/main.rt', dependencies: { json: '^1.0.0' } }),
      folderPath: folderPath,
      rules: projectRules,
    }),
  );
};

const loadSpecProject = async (
  versions: LockedRegistryVersion[],
  app: ProofCrate,
): Promise<BellResult<ProofProject>> =>
{
  const { context } = buildFakeRegistrySpecContext({ store: createPackageStore(await createTemporaryFolder()) });

  return loadStoredProject({
    context: context,
    versions: versions,
    ownCrates: [app],
    rootName: app.name,
    loadPrograms: (root) => loadCratePrograms(root, projectRules),
    commandText: 'bell x',
    sourceText: 'A package of app',
    mismatchFix: 'Take another version.',
  });
};

describe('loadStoredProject', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
  });

  it('puts the own crate above those of the store, with the programs loaded for it', async () =>
  {
    const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/lib.rt', internalCrateFolderNames: ['lines'] });
    const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt', dependencies: { text: '^1.0.0' } });
    const app = await createSpecAppCopy();

    const project = getSpecValue(await loadSpecProject([json, text], app));

    expect(project.crates.map((crate) => crate.name)).toEqual(['text', 'json', 'app']);
    expect(project.crates.map((crate) => crate.internalCrates.found.map((entry) => entry.name))).toEqual([
      ['text___lines'],
      [],
      ['app___codec'],
    ]);
    expect(project.crates.at(-1)?.folderPath).toBe(app.folderPath);
    expect(project.programs.found.map((program) => program.name)).toEqual(['admin']);
    expect(fakeRegistry.requests).toHaveLength(2);
  });

  it('names each package of a cycle through the own crate', async () =>
  {
    const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt', dependencies: { app: '^1.0.0' } });

    expect(getSpecError(await loadSpecProject([json], await createSpecAppCopy()))).toEqual({
      code: 'manifest-mismatch',
      message:
        'A package of app does not fit what the registry says of it: packages depend on each other in a cycle, app → json → app.',
      fix: 'Take another version.',
    });
  });
});
