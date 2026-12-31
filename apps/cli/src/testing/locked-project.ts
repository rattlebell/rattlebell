import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { CommandContext, ReportCommandEvent } from '../command.ts';
import type { SpecProofSystem } from './proof-system.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { buildSpecAcceptedCheck } from '@rattlebell/contract/package-document.fixtures';

import { installCommand } from '../commands/install.ts';
import { toolchainInstallCommand } from '../commands/toolchain.ts';
import { COMPILERS_FOLDER_NAME, createCompilerStore } from '../lib/compiler-store.ts';
import { saveManifest } from '../lib/project.ts';
import { openRegistryAccess } from '../lib/registry-access.ts';
import { createPackageStore, STORE_FOLDER_NAME } from '../lib/store.ts';
import { getSpecValue } from './bell-result.ts';
import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { specListedMacBuild, specListedRelease, specListedTestingRelease } from './compiler-release.ts';
import { specLoadedContracts } from './contracts.ts';
import { buildSpecCrateManifest, specTestingPin } from './project-crates.ts';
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
    registryUrl?: string;
    // Left out, those of the machine.
    env?: Record<string, string>;
    // Left out, the run is logged out.
    token?: string | null;
    // Left out, nobody hears the events of the run.
    report?: ReportCommandEvent;
  }) => CommandContext;
};

const createWillingProofSystem = (): SpecProofSystem =>
{
  return createSpecProofSystem({
    buildProject: (run) => buildSpecProgram(run, 'program'),
    loadContracts: () => Promise.resolve({ success: true, value: specLoadedContracts }),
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
};

// A machine with an empty home of bell.
export const createSpecMachine = async (params: {
  cwd: string;
  host?: CommandContext['host'] | undefined;
  env?: Record<string, string> | undefined;
  // Left out, one that builds, proves, and takes as formatted whatever it gets, and reads specLoadedContracts in it.
  proofSystem?: SpecProofSystem | undefined;
}): Promise<SpecMachine> =>
{
  const homeFolderPath = await createTemporaryFolder();
  const storeFolderPath = join(homeFolderPath, STORE_FOLDER_NAME);
  const proofSystem = params.proofSystem ?? createWillingProofSystem();

  return {
    homeFolderPath: homeFolderPath,
    proofSystem: proofSystem,
    buildContext: (run) =>
    {
      const runFetch = run.fetch ?? fakeRegistry.fetch;
      const context = buildSpecCommandContextFromFetch({
        cwd: params.cwd,
        env: run.env ?? params.env ?? {},
        ...(run.registryUrl === undefined ? {} : { registryUrl: run.registryUrl }),
        fetch: runFetch,
        store: createPackageStore(storeFolderPath),
        compilers: createCompilerStore(join(homeFolderPath, COMPILERS_FOLDER_NAME)),
        buildProofSystem: proofSystem.buildProofSystem,
        host: params.host,
        token: run.token ?? null,
        report: run.report ?? (() => undefined),
      });

      return {
        ...context,
        ...openRegistryAccess({ ...context, storeFolderPath: storeFolderPath, isOffline: run.isOffline }),
      };
    },
  };
};

// Locks the toolchain for a Mac beside the one of the pin, as another machine did.
export const lockSpecMacToolchain = async (folderPath: string): Promise<void> =>
{
  const otherMachine = await createSpecMachine({ cwd: folderPath });

  getSpecValue(
    await toolchainInstallCommand.run(
      { options: { 'target': 'aarch64-darwin', 'proof-kit': false, 'frozen-lockfile': null }, positionals: [] },
      otherMachine.buildContext({ isOffline: false }),
    ),
  );
  fakeRegistry.requests.splice(0);
};

// A project nothing was installed in, with the root file its manifest names; answers its folder.
export const createSpecProjectFolder = async (manifest: ProjectManifest): Promise<string> =>
{
  const folderPath = await createTemporaryFolder();
  const rootFilePath = join(folderPath, manifest.root);

  await mkdir(dirname(rootFilePath), { recursive: true });
  await writeFile(rootFilePath, 'fn main() {}\n');
  getSpecValue(await saveManifest({ folderPath: folderPath, manifest: manifest }));

  return folderPath;
};

// The project as a checkout has it, with a lockfile another machine wrote and without links; answers its folder.
const createSpecLockedProject = async (manifest: ProjectManifest): Promise<string> =>
{
  const folderPath = await createSpecProjectFolder(manifest);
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
const installSpecCheckout = async (checkout: SpecCheckout): Promise<void> =>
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
  params: {
    manifest?: ProjectManifest;
    host?: CommandContext['host'];
    env?: Record<string, string>;
    // Left out, the one of createSpecMachine.
    proofSystem?: SpecProofSystem | undefined;
  } = {},
): Promise<SpecCheckout> =>
{
  const folderPath = await createSpecLockedProject(params.manifest ?? specLockedAppManifest);
  const machine = await createSpecMachine({
    cwd: folderPath,
    host: params.host,
    env: params.env,
    proofSystem: params.proofSystem,
  });

  return { folderPath: folderPath, machine: machine };
};

// The first compiler with test and strength support needs dependencies checked with that same release.
export const serveSpecTestingPackage = (name: string): void =>
{
  serveSpecPackage(name, { platform: [buildSpecAcceptedCheck([{}], specListedTestingRelease.compiler)] });
};

// The app of serveSpecLockedApp with its packages installed, before any further request, on a machine with this proof
// system.
export const createSpecInstalledCheckout = async (
  proofSystem?: SpecProofSystem,
  release: 'default' | 'testing' = 'default',
): Promise<SpecCheckout> =>
{
  if (release === 'testing')
  {
    fakeRegistry.reset();
    serveSpecTestingPackage('geometry');
    serveSpecTestingPackage('shapes');
    serveSpecToolchainList([specListedTestingRelease]);
    serveSpecArchives(specListedTestingRelease);
  }
  else
  {
    serveSpecLockedApp();
  }

  const checkout = await createSpecCheckout({
    manifest: release === 'testing' ? { ...specLockedAppManifest, rattle: specTestingPin } : specLockedAppManifest,
    proofSystem: proofSystem,
  });

  await installSpecCheckout(checkout);
  fakeRegistry.requests.splice(0);

  return checkout;
};
