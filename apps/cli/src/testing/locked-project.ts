import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProjectManifest } from '@rattlebell/contract/manifest';
import type { ContractsOutcome } from '@rattlebell/proof-system/proof-system';

import type { CommandContext } from '../command.ts';
import type { SpecProofSystem } from './proof-system.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';

import { installCommand } from '../commands/install.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from '../lib/compiler-store.ts';
import { saveManifest } from '../lib/project.ts';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { createPackageStore, STORE_FOLDER_NAME } from '../lib/store.ts';
import { getSpecValue } from './bell-result.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { specListedMacBuild, specListedRelease } from './compiler-release.ts';
import { specLoadedContracts } from './contracts.ts';
import { buildSpecCrateManifest } from './project-crates.ts';
import { buildSpecCrateAnswer, buildSpecProgram, createSpecProofSystem, specAcceptedAnswer } from './proof-system.ts';
import { serveSpecArchives, serveSpecPackage, serveSpecToolchainList } from './served-answers.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// A project of two packages that pins the release serveSpecLockedApp serves.
export const specLockedAppManifest = buildSpecCrateManifest({
  name: 'app',
  root: 'src/main.rt',
  dependencies: { geometry: '^1.0.0', shapes: '^1.0.0' },
  rattle: SPEC_PIN,
});

// The fakeRegistry with all that specLockedAppManifest needs, on a machine of either kind.
export const serveSpecLockedApp = (): void =>
{
  fakeRegistry.reset();
  serveSpecPackage('geometry');
  serveSpecPackage('shapes');
  serveSpecToolchainList([specListedRelease, specListedMacBuild]);
  serveSpecArchives(specListedRelease);
  serveSpecArchives(specListedMacBuild);
};

export type SpecMachine = {
  homeFolderPath: string;
  proofSystem: SpecProofSystem;
  // The context of a run on the real stores of this machine and the real access of the registry.
  buildContext: (run: {
    isOffline: boolean;
    // Left out, the one of the fakeRegistry.
    fetch?: typeof fetch;
  }) => CommandContext;
};

// A machine with an empty home of bell, whose toolchain builds, proves, reads, and takes as formatted whatever it gets.
export const createSpecMachine = async (params: {
  cwd: string;
  host?: CommandContext['host'] | undefined;
  env?: Record<string, string> | undefined;
  // Left out, each crate offers specLoadedContracts.
  contracts?: ContractsOutcome;
}): Promise<SpecMachine> =>
{
  const homeFolderPath = await createTemporaryFolder();
  const storeFolderPath = join(homeFolderPath, STORE_FOLDER_NAME);
  const proofSystem = createSpecProofSystem({
    buildProject: (run) => buildSpecProgram(run, 'program'),
    loadContracts: () => Promise.resolve({ success: true, value: params.contracts ?? specLoadedContracts }),
    proveProject: (run) =>
    {
      return Promise.resolve({
        success: true,
        value: { crates: run.project.crates.map((crate) => buildSpecCrateAnswer(crate.name, specAcceptedAnswer)) },
      });
    },
    formatSources: (run) =>
    {
      return Promise.resolve({
        success: true,
        value: run.sources.map((source) =>
        {
          return { kind: 'formatted', content: source.content };
        }),
      });
    },
  });

  return {
    homeFolderPath: homeFolderPath,
    proofSystem: proofSystem,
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
        report: () => undefined,
      });

      return {
        ...context,
        ...openRegistryAccess({ ...context, storeFolderPath: storeFolderPath, isOffline: run.isOffline }),
      };
    },
  };
};

// The project as a checkout has it, with a lockfile another machine wrote and without links; answers its folder.
const createSpecLockedProject = async (manifest: ProjectManifest): Promise<string> =>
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

export type SpecCheckout = {
  folderPath: string;
  machine: SpecMachine;
};

// Installs what the lockfile of the project locks, on its machine.
export const installSpecCheckout = async (checkout: SpecCheckout): Promise<void> =>
{
  getSpecValue(
    await installCommand.run(
      { options: { 'frozen-lockfile': true }, positionals: [] },
      checkout.machine.buildContext({ isOffline: false }),
    ),
  );
};

// Such a project, specLockedAppManifest where none is given, on a machine that has run no command in it.
export const createSpecCheckout = async (
  params: { manifest?: ProjectManifest; host?: CommandContext['host']; env?: Record<string, string>; } = {},
): Promise<SpecCheckout> =>
{
  const folderPath = await createSpecLockedProject(params.manifest ?? specLockedAppManifest);
  const machine = await createSpecMachine({ cwd: folderPath, host: params.host, env: params.env });

  return { folderPath: folderPath, machine: machine };
};
