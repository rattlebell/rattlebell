import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { CommandContext, CommandEvent } from '../command.ts';

import { buildGzipArchive } from '@rattlebell/archive/archive.fixtures';
import { computeIntegrity } from '@rattlebell/archive/integrity';
import { buildBytesAnswer, buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import { saveManifest } from '../lib/project.ts';
import { createPackageStore } from '../lib/store.ts';
import { getSpecValue } from '../testing/bell-result.ts';
import { buildSpecCommandContextFromFetch, listSpecNoticeTexts } from '../testing/command-context.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { installingCommands, specTwoDependenciesManifest } from '../testing/installing-commands.ts';
import { buildSpecPackageDocumentFromVersions, buildSpecPackageVersion } from '../testing/package-documents.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';

const answerPackage = (name: string, version: string): void =>
{
  const manifestText = JSON.stringify(buildSpecCrateManifest({ name: name, version: version }));
  const archiveBytes = buildGzipArchive([
    { path: 'rattlebell.json', type: 'File', mode: 0o644, body: manifestText },
    { path: 'src/lib.rt', type: 'File', mode: 0o644, body: 'pub fn read() {}\n' },
  ]);
  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: [
      buildSpecPackageVersion({
        name: name,
        version: version,
        integrity: computeIntegrity(archiveBytes),
        publishedAt: '2025-01-01T00:00:00.000Z',
      }),
    ],
  });

  fakeRegistry.answerRoute(`GET /api/v1/packages/${name}/document`, [buildJsonAnswer(200, document)]);
  fakeRegistry.answerRoute(`GET ${buildTarballPath(toSpecName(name), toSpecVersion(version))}`, [
    buildBytesAnswer(200, archiveBytes),
  ]);
};

type SpecProject = {
  folderPath: string;
  context: CommandContext;
  events: CommandEvent[];
};

// On the real disk with the real store, which the other specs of an install replace.
const createSpecProject = async (): Promise<SpecProject> =>
{
  const folderPath = await createTemporaryFolder();
  const events: CommandEvent[] = [];

  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: specTwoDependenciesManifest }));

  return {
    folderPath: folderPath,
    context: buildSpecCommandContextFromFetch({
      cwd: folderPath,
      env: {},
      fetch: fakeRegistry.fetch,
      store: createPackageStore(await createTemporaryFolder()),
      report: (event) =>
      {
        events.push(event);
      },
    }),
    events: events,
  };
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
    answerPackage('json', '1.2.0');
    answerPackage('acme__file_path', '2.1.0');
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
    expect(listSpecNoticeTexts(project.events)).toEqual([]);
  });
});
