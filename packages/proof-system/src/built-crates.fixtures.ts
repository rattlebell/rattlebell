import type { AssumedFunctions } from '@rattlebell/contract/checks';
import type { InternalCrateName, PackageName } from '@rattlebell/contract/names';

import type { SamplePackage } from './cargo-rattle/sample-packages.fixtures.ts';
import type { StartTool } from './cargo-rattle/tool-run.ts';
import type { BuiltCrate, InstalledProofToolchain, ProofOutcome, ProofProject } from './proof-system.ts';

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildPackedArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { tolerateSystemCodes } from '@rattlebell/contract/system-call';

import { getMadeCratesFolderPath } from './cargo-rattle.ts';
import { listBuiltFileNames } from './cargo-rattle/built-crates.ts';
import {
  addFiles,
  appPackage,
  buildGreetingPackage,
  buildShoutPackage,
  greetingPackage,
  shoutPackage,
  shoutWithForeignFunctionPackage,
} from './cargo-rattle/sample-packages.fixtures.ts';
import { createSampleProofSystem, createSampleRun } from './cargo-rattle/sample-runs.fixtures.ts';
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

// The proofs a crate is collected from.
export type SampleProofNames = [SampleProjectName, ...SampleProjectName[]];

// Of each sample project the library acme__greeting, and acme__shout above it.
export const sampleLibraryPackages: Record<SampleProjectName, [greeting: SamplePackage, shout: SamplePackage]> = {
  honest: [greetingPackage, shoutPackage],
  falseContract: [falseGreetingPackage, falseShoutPackage],
  falseModule: [falseModuleGreetingPackage, falseShoutPackage],
};

// The program acme__app above acme__shout, which declares a foreign function that nothing calls.
export const foreignFunctionPackages = [greetingPackage, shoutWithForeignFunctionPackage, appPackage];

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

// What a built crate is collected from.
type CollectedProof = {
  outcome: Pick<ProofOutcome, 'crates'>;
  madeCratesFolderPath: string;
};

export type SampleProof = CollectedProof & {
  outcome: ProofOutcome;
  project: ProofProject;
};

// Proves the packages. The tool leaves the files of each crate it reached, whatever it answers.
export const proveSamplePackages = async (params: {
  // One that does not exist yet.
  folderPath: string;
  packages: SamplePackage[];
  toolchain: InstalledProofToolchain;
  // The tool of the toolchain when left out.
  startTool?: StartTool;
  // None when left out.
  builtCrates?: BuiltCrate[];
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
    crateTakerPath: crateTakerPath,
    startTool: params.startTool ?? startNativeTool,
  });
  const result = await proofSystem.proveProject({ ...run, builtCrates: params.builtCrates ?? [] });

  if (!result.success)
  {
    throw new Error(`The sample packages could not be proved: ${result.error.message}`);
  }

  return {
    outcome: result.value,
    madeCratesFolderPath: getMadeCratesFolderPath(run.workFolderPath),
    project: run.project,
  };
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

export const buildPackedFilePath = (builtCrate: BuiltCrate, fileName: string): string =>
{
  return join(builtCrate.folderPath, buildPackedArtifactFileName(fileName));
};

// The built crate with the bytes, packed, as its file of that name, in place of one it already holds.
export const putBuiltFile = async (params: {
  builtCrate: BuiltCrate;
  fileName: string;
  bytes: Uint8Array;
}): Promise<BuiltCrate> =>
{
  await writeFile(buildPackedFilePath(params.builtCrate, params.fileName), zstdCompressSync(params.bytes));

  return {
    ...params.builtCrate,
    files: {
      ...params.builtCrate.files,
      [params.fileName]: { integrity: computeIntegrity(params.bytes), sizeBytes: params.bytes.length },
    },
  };
};

// The unpacked bytes of a file of the built crate.
export const loadBuiltFile = async (builtCrate: BuiltCrate, fileName: string): Promise<Buffer> =>
{
  return zstdDecompressSync(await readFile(buildPackedFilePath(builtCrate, fileName)));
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

// As the accepted answer of the proof names them. A package it did not accept has no such answer, so its list is none
// that could be whole.
const getAssumedFunctions = (outcome: Pick<ProofOutcome, 'crates'>, packageName: PackageName): AssumedFunctions =>
{
  const answer = outcome.crates.find((crate) => crate.name === packageName)?.answer;

  return answer?.state === 'accepted' ? answer.cause.assumed : { functionNames: [], isComplete: false };
};

// Packs each file a proof takes of a crate of the package into a new folder, from the first of the proofs that holds it.
// One that none holds is left out. The first proof says what the package assumes.
export const collectBuiltCrate = async (params: {
  manifest: Pick<SamplePackage['manifest'], 'name' | 'version'>;
  // The main crate when left out.
  internalCrateName?: InternalCrateName;
  proofs: [CollectedProof, ...CollectedProof[]];
}): Promise<BuiltCrate> =>
{
  const crateName = params.internalCrateName ?? params.manifest.name;
  let builtCrate: BuiltCrate = {
    name: crateName,
    version: params.manifest.version,
    folderPath: await createTemporaryFolder(),
    files: {},
    assumed: getAssumedFunctions(params.proofs[0].outcome, params.manifest.name),
  };

  for (const fileName of listBuiltFileNames(crateName))
  {
    const bytes = await loadFirstFile(
      params.proofs.map((proof) => join(proof.madeCratesFolderPath, crateName, fileName)),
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
  proofNames: SampleProofNames;
}): Promise<BuiltCrate> =>
{
  const [firstName, ...otherNames] = params.proofNames;

  return collectBuiltCrate({
    manifest: params.samplePackage.manifest,
    proofs: [params.sampleProofs[firstName], ...otherNames.map((name) => params.sampleProofs[name])],
  });
};
