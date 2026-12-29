import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { LockedRegistryVersion } from '../lib/locked-packages.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { packageNameSchema } from '@rattlebell/contract/names';
import { buildTarballPath } from '@rattlebell/contract/registry-layout';

import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { specListedRelease, specLockedRelease } from '../testing/compiler-release.ts';
import { createSpecMachine } from '../testing/locked-project.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { serveSpecArchives, serveSpecToolchainList } from '../testing/served-answers.ts';
import { serveSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { formatOtherVersionFix, loadPublishedProject, runInPublishedBuild } from './published-source.ts';

const SOURCE_FIX = 'Take another version.';

type SpecTree = {
  root: LockedRegistryVersion;
  dependencies: LockedRegistryVersion[];
};

// @acme/http with the program serve beside its library, and json below it.
const serveSpecTree = (): SpecTree =>
{
  const json = serveSpecTarball({
    manifest: buildSpecCrateManifest({ name: 'json', root: 'src/lib.rt' }),
    files: { 'src/lib.rt': 'pub fn parse() {}\n' },
  });
  const http = serveSpecTarball({
    manifest: buildSpecCrateManifest({ name: 'acme__http', root: 'src/lib.rt', dependencies: { json: '^1.0.0' } }),
    files: { 'src/lib.rt': 'pub fn read() {}\n', 'bins/serve/src/main.rt': 'fn main() {}\n' },
  });

  return { root: http, dependencies: [json] };
};

const loadSpecProject = (machine: SpecMachine, tree: SpecTree): ReturnType<typeof loadPublishedProject> =>
{
  return loadPublishedProject({
    context: machine.buildContext({ isOffline: false }),
    commandText: 'bell docs',
    root: tree.root,
    dependencies: tree.dependencies,
    sourceFix: SOURCE_FIX,
  });
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('formatOtherVersionFix', () =>
{
  it('names the command that takes a version', () =>
  {
    const name = packageNameSchema.parse('acme__http');

    expect(formatOtherVersionFix('bell docs', name)).toBe(
      'Run `bell docs` with another version of @acme/http, written as <name>@<version>.',
    );
    expect(formatOtherVersionFix('bell update -g', name)).toBe(
      'Run `bell add -g` with another version of @acme/http, written as <name>@<version>.',
    );
  });
});

describe('loadPublishedProject', () =>
{
  it('answers each crate from the package store with the programs of the root, and downloads a tarball once', async () =>
  {
    const tree = serveSpecTree();
    const machine = await createSpecMachine({ cwd: await createTemporaryFolder() });
    const { store } = machine.buildContext({ isOffline: false });

    const project = getSpecValue(await loadSpecProject(machine, tree));

    expect(project.crates.map((crate) => [crate.name, crate.folderPath])).toEqual(
      [...tree.dependencies, tree.root].map((version) => [version.name, store.getPackageFolderPath(version)]),
    );
    expect(project.programs).toMatchObject({ found: [{ name: 'serve' }], faults: [] });

    getSpecValue(await loadSpecProject(machine, tree));

    expect(fakeRegistry.requests.map((request) => request.path).toSorted()).toEqual(
      [tree.root, ...tree.dependencies].map((version) => buildTarballPath(version.name, version.version)).toSorted(),
    );
  });

  it('refuses a source that does not fit the versions below it, with the fix of its caller', async () =>
  {
    const tree = serveSpecTree();
    const machine = await createSpecMachine({ cwd: await createTemporaryFolder() });

    expect(getSpecError(await loadSpecProject(machine, { root: tree.root, dependencies: [] }))).toEqual({
      code: 'manifest-mismatch',
      message:
        'The source of @acme/http 1.0.0 does not fit what the registry says of it: @acme/http depends on json, which the registry does not list.',
      fix: SOURCE_FIX,
    });
  });
});

describe('runInPublishedBuild', () =>
{
  it('brings the toolchain, and lends each run an empty folder that goes with it', async () =>
  {
    serveSpecToolchainList([specListedRelease]);
    serveSpecArchives(specListedRelease);
    const tree = serveSpecTree();
    const machine = await createSpecMachine({ cwd: await createTemporaryFolder() });
    const context = machine.buildContext({ isOffline: false });
    const project = getSpecValue(await loadSpecProject(machine, tree));

    const run = (): Promise<unknown> =>
    {
      return runInPublishedBuild({
        context: context,
        commandText: 'bell docs',
        route: { kind: 'native', pythonPath: '/usr/bin/python3' },
        toolchain: specLockedRelease,
        project: project,
        run: async (compilerRun, workFolderPath) =>
        {
          const foundNames = await readdir(workFolderPath);

          await writeFile(join(workFolderPath, 'left'), '');

          return {
            success: true,
            value: {
              foundNames: foundNames,
              compiler: compilerRun.run.toolchain.compiler,
              isProjectHandedOver: compilerRun.run.project === project,
            },
          };
        },
      });
    };

    for (const outcome of [await run(), await run()])
    {
      expect(outcome).toEqual({
        success: true,
        value: { foundNames: [], compiler: specLockedRelease.compiler, isProjectHandedOver: true },
      });
    }

    expect((await readdir(context.store.rootFolderPath)).filter((name) => name.startsWith('.program-build-')))
      .toEqual([]);
  });
});
