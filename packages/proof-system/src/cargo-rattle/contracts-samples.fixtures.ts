import type { InstalledProofToolchain } from '../proof-system.ts';
import type { SampleRun } from './sample-runs.fixtures.ts';
import type { StartTool } from './tool-run.ts';

import { join } from 'node:path';

import { buildSpecFoundationCompiler } from '@rattlebell/contract/compilers.fixtures';
import { builtContractsDocumentSchema, contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import { expect } from 'vitest';

import { buildContractsDocument } from '../contracts-document.ts';
import { buildRecordedContractsPath } from '../recorded-contracts.fixtures.ts';
import {
  greetingMainPackage,
  greetingWithInternalCratesPackage,
  loadPackageFolder,
  shapesPackage,
  shoutWithInternalCratesPackage,
} from './sample-packages.fixtures.ts';
import { createSampleProofSystem, createSampleRun, RUN_TIMEOUT_SECONDS } from './sample-runs.fixtures.ts';

// A project whose contracts the adapter lists. Its document stands in the folder recorded-documents, under the name of
// its recording.
type ContractsSample = Pick<SampleRun, 'title' | 'recordingName' | 'packages'>;

const examplesFolderPath = join(import.meta.dirname, '..', '..', '..', '..', 'examples');
// Of each published version the manifest and src/ as they were published, never edited. The contracts are listed from
// these alone, so what a clause names below specs/ is not there.
const publishedFolderPath = join(import.meta.dirname, 'published-packages');

const exampleGreetingPackage = await loadPackageFolder(join(examplesFolderPath, 'bell_example_greeting'));
const exampleShoutPackage = await loadPackageFolder(join(examplesFolderPath, 'bell_example_shout'));

export const contractsSamples: ContractsSample[] = [
  {
    title: 'lists a declaration of each kind with its doc comment, and none of a program beside the library',
    recordingName: 'contracts-loaded',
    packages: [shapesPackage],
  },
  {
    title: 'lists no function the compiler writes into a crate with a main function',
    recordingName: 'contracts-of-main-loaded',
    packages: [greetingMainPackage],
  },
  {
    title: 'lists what a library offers, and nothing of its internal crates',
    recordingName: 'contracts-above-internal-crates',
    packages: [greetingWithInternalCratesPackage, shoutWithInternalCratesPackage],
  },
  {
    title: 'lists what the example bell_example_greeting offers',
    recordingName: 'contracts-of-example-greeting',
    packages: [exampleGreetingPackage],
  },
  {
    title: 'lists what the example bell_example_shout offers, and nothing of the library below it',
    recordingName: 'contracts-of-example-shout',
    packages: [exampleGreetingPackage, exampleShoutPackage],
  },
  {
    title: 'lists nothing for the example bell_example_app, which is a program',
    recordingName: 'contracts-of-example-app',
    packages: [
      exampleGreetingPackage,
      exampleShoutPackage,
      await loadPackageFolder(join(examplesFolderPath, 'bell_example_app')),
    ],
  },
  {
    title: 'lists what the published package rattlebell__hex offers',
    recordingName: 'contracts-of-hex',
    packages: [await loadPackageFolder(join(publishedFolderPath, 'rattlebell__hex'))],
  },
  {
    title: 'lists what the published package rattlebell__checksum offers',
    recordingName: 'contracts-of-checksum',
    packages: [await loadPackageFolder(join(publishedFolderPath, 'rattlebell__checksum'))],
  },
  {
    title: 'lists what the published package rattlebell__base64 offers',
    recordingName: 'contracts-of-base64',
    packages: [await loadPackageFolder(join(publishedFolderPath, 'rattlebell__base64'))],
  },
];

// Runs the sample and holds its document against the recorded one and against both schemas of the format.
export const expectRecordedDocument = async (params: {
  sample: ContractsSample;
  toolchain: InstalledProofToolchain;
  pythonPath: string;
  startTool: StartTool;
}): Promise<void> =>
{
  const run = await createSampleRun({
    packages: params.sample.packages,
    toolchain: params.toolchain,
    buildMode: 'development',
    timeoutSeconds: RUN_TIMEOUT_SECONDS,
  });
  const contracts = await createSampleProofSystem({
    workFolderPath: run.workFolderPath,
    pythonPath: params.pythonPath,
    startTool: params.startTool,
  }).loadContracts(run);
  const manifest = params.sample.packages.at(-1)?.manifest;

  if (!contracts.success || contracts.value.kind !== 'loaded' || manifest === undefined)
  {
    throw new Error(`The sample ${params.sample.recordingName} lists no contracts: ${JSON.stringify(contracts)}`);
  }

  // Names one compiler whatever release ran, since the releases list the same.
  const document = buildContractsDocument(
    { name: manifest.name, version: manifest.version, compiler: buildSpecFoundationCompiler() },
    contracts.value,
  );

  if (!document.success)
  {
    throw new Error(`The document of ${params.sample.recordingName} takes ${document.error.sizeBytes} bytes.`);
  }

  // Each text is clean already, so neither schema changes one.
  expect(builtContractsDocumentSchema.parse(document.value)).toEqual(document.value);
  expect(contractsDocumentSchema.parse(document.value)).toEqual({
    ...document.value,
    functions: document.value.functions.map((entry) => ({ ...entry, findings: [] })),
  });
  await expect(`${JSON.stringify(document.value, null, 2)}\n`).toMatchFileSnapshot(
    buildRecordedContractsPath(params.sample.recordingName),
  );
};
