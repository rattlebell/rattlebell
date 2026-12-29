import { beforeEach, describe, expect, it } from 'vitest';

import type { BellResult } from '@rattlebell/contract/errors';
import type { ProofPackage } from '@rattlebell/proof-system/proof-project';
import type { ProofProject } from '@rattlebell/proof-system/proof-system';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';

import { buildBytesAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import { loadFolderPrograms } from '../lib/crate-manifests.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext } from '../testing/command-context.ts';
import { toSpecVersion } from '../testing/dependency-commands.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { serveSpecVersion } from '../testing/resolved-packages.ts';
import { buildSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { loadStoredProject } from './stored-project.ts';

// The copy of the project app, which needs json and holds the program admin beside its own.
const createSpecAppCopy = async (): Promise<ProofPackage> =>
{
  return {
    manifest: buildSpecCrateManifest({ name: 'app', root: 'src/main.rt', dependencies: { json: '^1.0.0' } }),
    folderPath: await createTemporaryFolderOfFiles({
      'src/main.rt': '// app\n',
      'bins/admin/src/main.rt': '// admin\n',
    }),
  };
};

const loadSpecProject = async (
  versions: LockedRegistryVersion[],
  app: ProofPackage,
): Promise<BellResult<ProofProject>> =>
{
  const { context } = buildFakeRegistrySpecContext({ store: createPackageStore(await createTemporaryFolder()) });

  return loadStoredProject({
    context: context,
    versions: versions,
    ownPackages: [app],
    rootName: app.manifest.name,
    loadPrograms: (root) => loadFolderPrograms(root.folderPath),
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

  it('puts the own package above the crates of the store, with the programs loaded for it', async () =>
  {
    const text = serveSpecVersion({ name: 'text', rootFilePath: 'src/lib.rt' });
    const json = serveSpecVersion({ name: 'json', rootFilePath: 'src/lib.rt', dependencies: { text: '^1.0.0' } });
    const app = await createSpecAppCopy();

    const project = getSpecValue(await loadSpecProject([json, text], app));

    expect(project.crates.map((crate) => crate.name)).toEqual(['text', 'json', 'app']);
    expect(project.crates.at(-1)?.folderPath).toBe(app.folderPath);
    expect(project.programs.found.map((program) => program.name)).toEqual(['admin']);
    expect(fakeRegistry.requests).toHaveLength(2);
  });

  it('refuses a crate whose manifest names another version than the one asked for', async () =>
  {
    const served = buildSpecTarball({
      manifest: buildSpecCrateManifest({ name: 'json', root: 'src/lib.rt' }),
      files: { 'src/lib.rt': '// json\n' },
    });
    const json: LockedRegistryVersion = { ...served.version, version: toSpecVersion('1.1.0') };
    fakeRegistry.answerRoute(`GET ${buildTarballPath(json.name, json.version)}`, [
      buildBytesAnswer(200, served.bytes),
    ]);

    expect(getSpecError(await loadSpecProject([json], await createSpecAppCopy()))).toEqual({
      code: 'manifest-mismatch',
      message:
        'A package of app does not fit what the registry says of it: rattlebell.json of json 1.1.0 names json 1.0.0.',
      fix: 'Take another version.',
    });
  });

  it('names each package of a cycle through the own package', async () =>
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
