import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ImportedToolchain, ListedToolchain } from '@rattlebell/contract/listed-toolchains';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { SpecPackageVersionParams } from './package-documents.ts';
import type { SpecProofSystem } from './proof-system.ts';

import { buildBytesAnswer, buildJsonAnswer, fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { getCompilerArchives } from '@rattlebell/contract/listed-toolchains';
import { buildCompilerArchivePath } from '@rattlebell/contract/registry-layout';

import { installCommand } from '../commands/install.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from '../lib/compiler-store.ts';
import { saveManifest } from '../lib/project.ts';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { createPackageStore, STORE_FOLDER_NAME } from '../lib/store.ts';
import { getSpecValue } from './bell-result.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import {
  specBuildBytes,
  specListedMacBuild,
  specListedRelease,
  specMacBuildBytes,
  specProofKitBytes,
} from './compiler-release.ts';
import { buildSpecPackageDocumentFromVersions, buildSpecPackageVersion } from './package-documents.ts';
import { buildSpecCrateManifest } from './project-crates.ts';
import { buildSpecCrateAnswer, buildSpecProgram, createSpecProofSystem, specAcceptedAnswer } from './proof-system.ts';
import { serveSpecTarball } from './tarballs.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// A project of two packages that pins the release the registry of specRegistryContent lists.
export const specLockedAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0', shapes: '^1.0.0' },
  rattle: SPEC_PIN,
});

// Puts version 1.0.0 of the library on the fakeRegistry, or its document alone anew with other fields.
export const serveSpecLibrary = (
  name: string,
  fields: Partial<Pick<SpecPackageVersionParams, 'platform' | 'yank'>> = {},
): void =>
{
  const { integrity } = serveSpecTarball({
    manifest: buildSpecCrateManifest({ name: name, root: 'src/lib.rt' }),
    files: { 'src/lib.rt': 'pub fn read() {}\n' },
  });
  const document = buildSpecPackageDocumentFromVersions({
    name: name,
    versions: [
      buildSpecPackageVersion({
        name: name,
        version: '1.0.0',
        integrity: integrity,
        publishedAt: '2025-01-01T00:00:00.000Z',
        ...fields,
      }),
    ],
  });

  fakeRegistry.answerRoute(`GET /api/v1/packages/${name}/document`, [buildJsonAnswer(200, document)]);
};

const serveSpecArchives = (toolchain: ImportedToolchain, buildBytes: Buffer): void =>
{
  const { build, proofKit } = getCompilerArchives(toolchain);

  fakeRegistry.answerRoute(`GET ${buildCompilerArchivePath(build)}`, [buildBytesAnswer(200, buildBytes)]);

  if (proofKit !== null)
  {
    fakeRegistry.answerRoute(`GET ${buildCompilerArchivePath(proofKit)}`, [buildBytesAnswer(200, specProofKitBytes)]);
  }
};

export const serveSpecToolchainList = (toolchains: ListedToolchain[]): void =>
{
  fakeRegistry.answerRoute('GET /api/v1/toolchain-list', [buildJsonAnswer(200, { toolchains: toolchains })]);
};

// The fakeRegistry with all that specLockedAppManifest needs, on a machine of either kind.
export const serveSpecLockedApp = (): void =>
{
  fakeRegistry.reset();
  serveSpecLibrary('geometry');
  serveSpecLibrary('shapes');
  serveSpecToolchainList([specListedRelease, specListedMacBuild]);
  serveSpecArchives(specListedRelease, specBuildBytes);
  serveSpecArchives(specListedMacBuild, specMacBuildBytes);
};

export type SpecMachine = {
  homeFolderPath: string;
  proofSystem: SpecProofSystem;
  reportedEvents: CommandEvent[];
  // The context of a run on the real stores of this machine and the real access of the registry.
  buildContext: (run: {
    isOffline: boolean;
    // Left out, the one of the fakeRegistry.
    fetch?: typeof fetch;
  }) => CommandContext;
};

// A machine with an empty home of bell, whose compiler builds and proves whatever it gets.
export const createSpecMachine = async (params: {
  cwd: string;
  host?: CommandContext['host'] | undefined;
  env?: Record<string, string> | undefined;
}): Promise<SpecMachine> =>
{
  const homeFolderPath = await createTemporaryFolder();
  const storeFolderPath = join(homeFolderPath, STORE_FOLDER_NAME);
  const reportedEvents: CommandEvent[] = [];
  const proofSystem = createSpecProofSystem({
    buildProject: (run) => buildSpecProgram(run, 'program'),
    proveProject: (run) =>
    {
      return Promise.resolve({
        success: true,
        value: { crates: run.project.crates.map((crate) => buildSpecCrateAnswer(crate.name, specAcceptedAnswer)) },
      });
    },
  });

  return {
    homeFolderPath: homeFolderPath,
    proofSystem: proofSystem,
    reportedEvents: reportedEvents,
    buildContext: (run) =>
    {
      const runFetch = run.fetch ?? fakeRegistry.fetch;
      const context = buildSpecCommandContextFromFetch({
        cwd: params.cwd,
        env: params.env ?? {},
        fetch: runFetch,
        store: createPackageStore(storeFolderPath),
        compilers: createCompilerStore(join(homeFolderPath, COMPILERS_FOLDER_NAME)),
        buildProofSystem: proofSystem.buildProofSystem,
        host: params.host,
        report: (event) =>
        {
          reportedEvents.push(event);
        },
      });

      return {
        ...context,
        ...openRegistryAccess({ ...context, storeFolderPath: storeFolderPath, isOffline: run.isOffline }),
      };
    },
  };
};

// The project as a checkout has it, with a lockfile another machine wrote and without links; answers its folder.
export const createSpecLockedProject = async (
  manifest: ProjectManifest = specLockedAppManifest,
): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();

  await mkdir(join(folderPath, 'src'));
  await writeFile(join(folderPath, 'src', 'main.rt'), 'fn main() {}\n');
  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: manifest }));

  const otherMachine = await createSpecMachine({ cwd: folderPath });

  getSpecValue(
    await installCommand.run(
      { options: { 'frozen-lockfile': null }, positionals: [] },
      otherMachine.buildContext({ isOffline: false }),
    ),
  );
  await rm(join(folderPath, '.rattlebell'), { recursive: true });
  fakeRegistry.requests.splice(0);

  return folderPath;
};
