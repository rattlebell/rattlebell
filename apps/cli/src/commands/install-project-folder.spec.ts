import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { FakeRegistrySpecContext } from '../testing/command-context.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
} from '@rattlebell/contract/package-document.fixtures';

import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { buildFakeRegistrySpecContext, listSpecNoticeTexts } from '../testing/command-context.ts';
import { installingCommands, specTwoDependenciesManifest } from '../testing/installing-commands.ts';
import { serveSpecPackage } from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';

type SpecProject = FakeRegistrySpecContext & {
  folderPath: string;
};

// On the real disk with the real store, which the other specs of an install replace.
const createSpecProject = async (): Promise<SpecProject> =>
{
  const folderPath = await createTemporaryFolder();

  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: specTwoDependenciesManifest }));

  const run = buildFakeRegistrySpecContext({
    cwd: folderPath,
    store: createPackageStore(await createTemporaryFolder()),
  });

  return { folderPath: folderPath, context: run.context, reportedEvents: run.reportedEvents };
};

const loadEntryNames = async (folderPath: string): Promise<string[]> =>
{
  return (await readdir(folderPath)).toSorted();
};

// As bell 0.9 to 0.11 wrote it, for an earlier version of the project with one dependency.
const oldRattleManifestText = `{
  "name": "app",
  "version": "0.9.0",
  "crates": {
    "json": {
      "path": ".rattlebell/rattle/json",
      "deps": [
        "std"
      ]
    },
    "app": {
      "path": ".",
      "deps": [
        "std",
        "json"
      ]
    }
  }
}
`;

describe('the folder of a project after a command that installs', () =>
{
  beforeEach(() =>
  {
    fakeRegistry.reset();
    serveSpecPackage('json', { version: '1.2.0' });
    serveSpecPackage('acme__file_path', { version: '2.1.0' });
  });

  it.each(installingCommands)('holds the two project files and the links alone after $title', async (command) =>
  {
    const project = await createSpecProject();

    getSpecValue(await command.run(project.context));

    expect(await loadEntryNames(project.folderPath)).toEqual(['.rattlebell', 'rattlebell.json', 'rattlebell.lock']);
    expect(await loadEntryNames(join(project.folderPath, '.rattlebell'))).toEqual(['crates']);
  });

  it.each(installingCommands)('keeps a Rattle.json as it stands after $title, without a notice', async (command) =>
  {
    const project = await createSpecProject();
    const rattleManifestPath = join(project.folderPath, 'Rattle.json');

    await writeFile(rattleManifestPath, oldRattleManifestText);
    getSpecValue(await command.run(project.context));

    expect(await readFile(rattleManifestPath, 'utf8')).toBe(oldRattleManifestText);
    expect(await loadEntryNames(join(project.folderPath, '.rattlebell'))).toEqual(['crates']);
    expect(listSpecNoticeTexts(project.reportedEvents)).toEqual([]);
  });
});
