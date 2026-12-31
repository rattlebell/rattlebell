import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type { BuiltCrate, InstalledProofToolchain, ProofOutcome } from './proof-system.ts';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { crateNameSchema } from '@rattlebell/contract/names';
import { tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { listBuiltFileNames } from './cargo-rattle/built-crates.ts';
import {
  addFiles,
  appPackage,
  buildGreetingPackage,
  buildShoutPackage,
  greetingPackage,
  shoutPackage,
} from './cargo-rattle/sample-packages.fixtures.ts';
import {
  createSampleProofSystem,
  createSampleRun,
  shoutWithForeignFunctionPackage,
} from './cargo-rattle/sample-runs.fixtures.ts';
import { startNativeTool } from './cargo-rattle/tool-run.ts';
import { releasePythonPath } from './release.fixtures.ts';

export const crateTakerPath = join(import.meta.dirname, 'cargo-rattle', 'take-crates.py');

const FALSE_GREETING_TEXT = `pub fn greeting_volume() -> u8
    ensures { result ≡ 2 }
{
    1
}
`;

const falseGreetingPackage = buildGreetingPackage(FALSE_GREETING_TEXT);

// Its proof rests on the false contract of the package below it.
const falseShoutPackage = buildShoutPackage(`use acme__greeting::greeting_volume;

pub fn shout_volume() -> u8
    ensures { result ≡ 20 }
{
    greeting_volume() * 10
}
`);

const UNPROVED_MODULE_NAME = 'claims';

const falseModuleGreetingPackage = addFiles(
  buildGreetingPackage(`mod ${UNPROVED_MODULE_NAME};

pub use ${UNPROVED_MODULE_NAME}::greeting_volume;
`),
  { [`src/${UNPROVED_MODULE_NAME}.rt`]: FALSE_GREETING_TEXT },
);

export type SampleProjectName = 'honest' | 'falseContract' | 'falseModule';

// Of each sample project the library acme__greeting, and acme__shout above it.
export const sampleLibraryPackages: Record<SampleProjectName, [greeting: SamplePackage, shout: SamplePackage]> = {
  honest: [greetingPackage, shoutPackage],
  falseContract: [falseGreetingPackage, falseShoutPackage],
  falseModule: [falseModuleGreetingPackage, falseShoutPackage],
};

// The program acme__app above acme__shout, which declares a foreign function that nothing calls.
export const foreignFunctionPackages = [greetingPackage, shoutWithForeignFunctionPackage, appPackage];

// The folder of the tool below its target folder that holds a folder for each crate of the last proof.
export const getMadeCratesFolderPath = (workFolderPath: string): string =>
{
  return join(workFolderPath, 'target', 'prove', 'crates');
};

const startWithoutModule: StartTool = (tool) =>
{
  const [pythonPath, isolationOption, , ...toolArguments] = tool.command;

  if (pythonPath === undefined || isolationOption === undefined)
  {
    throw new Error('The command of the tool names no Python.');
  }

  return startNativeTool({
    ...tool,
    command: [
      pythonPath,
      isolationOption,
      join(import.meta.dirname, 'cargo-rattle', 'prove-unproved-module.fixtures.py'),
      tool.toolchainFolderPath,
      greetingPackage.manifest.name,
      UNPROVED_MODULE_NAME,
      ...toolArguments,
    ],
  });
};

export type SampleProof = {
  outcome: ProofOutcome;
  madeCratesFolderPath: string;
};

// Proves the packages with the plain tool, which leaves the files of each crate it reached, whatever it answers.
export const proveSamplePackages = async (params: {
  // One that does not exist yet.
  folderPath: string;
  packages: SamplePackage[];
  toolchain: InstalledProofToolchain;
  // The tool of the toolchain when left out.
  startTool?: StartTool;
}): Promise<SampleProof> =>
{
  const run = await createSampleRun({
    folderPath: params.folderPath,
    packages: params.packages,
    toolchain: params.toolchain,
    buildMode: 'development',
    timeoutSeconds: null,
  });
  const proofSystem = createSampleProofSystem({
    workFolderPath: run.workFolderPath,
    pythonPath: releasePythonPath,
    startTool: params.startTool ?? startNativeTool,
  });
  const result = await proofSystem.proveProject(run);

  if (!result.success)
  {
    throw new Error(`The sample packages could not be proved: ${result.error.message}`);
  }

  return { outcome: result.value, madeCratesFolderPath: getMadeCratesFolderPath(run.workFolderPath) };
};

// A proof of each sample project, the honest one below the calling program acme__app.
export const proveSampleProjects = async (
  folderPath: string,
  toolchain: InstalledProofToolchain,
): Promise<Record<SampleProjectName, SampleProof>> =>
{
  return {
    honest: await proveSamplePackages({
      folderPath: join(folderPath, 'honest'),
      packages: [...sampleLibraryPackages.honest, appPackage],
      toolchain: toolchain,
    }),
    falseContract: await proveSamplePackages({
      folderPath: join(folderPath, 'false-contract'),
      packages: sampleLibraryPackages.falseContract,
      toolchain: toolchain,
    }),
    falseModule: await proveSamplePackages({
      folderPath: join(folderPath, 'false-module'),
      packages: sampleLibraryPackages.falseModule,
      toolchain: toolchain,
      startTool: startWithoutModule,
    }),
  };
};

// The built crate with the bytes as its file of that name, in place of one it already holds.
export const putBuiltFile = async (params: {
  builtCrate: BuiltCrate;
  fileName: string;
  bytes: Uint8Array;
}): Promise<BuiltCrate> =>
{
  await writeFile(join(params.builtCrate.folderPath, params.fileName), params.bytes);

  return {
    ...params.builtCrate,
    fileIntegrities: {
      ...params.builtCrate.fileIntegrities,
      [params.fileName]: computeIntegrity(params.bytes),
    },
  };
};

const loadFirstFile = async (filePaths: string[]): Promise<Uint8Array | null> =>
{
  for (const filePath of filePaths)
  {
    const bytes = await tolerateSystemCodes(['ENOENT'], () => readFile(filePath));

    if (bytes !== null)
    {
      return bytes;
    }
  }

  return null;
};

// Copies each file a proof takes of the main crate of the package into a new folder, from the first of the folders that
// holds it. One that none holds is left out.
export const collectBuiltCrate = async (
  manifest: Pick<SamplePackage['manifest'], 'name' | 'version'>,
  madeCratesFolderPaths: string[],
): Promise<BuiltCrate> =>
{
  let builtCrate: BuiltCrate = {
    name: crateNameSchema.parse(manifest.name),
    version: manifest.version,
    folderPath: await createTemporaryFolder(),
    fileIntegrities: {},
  };

  for (const fileName of listBuiltFileNames(builtCrate.name))
  {
    const bytes = await loadFirstFile(
      madeCratesFolderPaths.map((folderPath) => join(folderPath, manifest.name, fileName)),
    );

    if (bytes !== null)
    {
      builtCrate = await putBuiltFile({ builtCrate: builtCrate, fileName: fileName, bytes: bytes });
    }
  }

  return builtCrate;
};

// The main crate of the package from the proofs of the sample projects, each file from the first proof that holds it.
export const collectSampleCrate = (params: {
  sampleProofs: Record<SampleProjectName, SampleProof>;
  samplePackage: SamplePackage;
  proofNames: SampleProjectName[];
}): Promise<BuiltCrate> =>
{
  return collectBuiltCrate(
    params.samplePackage.manifest,
    params.proofNames.map((name) => params.sampleProofs[name].madeCratesFolderPath),
  );
};
