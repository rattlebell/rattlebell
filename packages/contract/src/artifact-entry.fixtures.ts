import type { ArtifactEntry, ArtifactEntryInputs, ArtifactKind } from './artifact-entry.ts';
import type { CrateName } from './names.ts';

import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  artifactEntryInputsSchema,
  artifactEntryKeySchema,
  requiredArtifactKinds,
} from './artifact-entry.ts';
import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { buildSpecIntegrity, specIntegrities } from './listed-toolchains.fixtures.ts';
import { crateNameSchema } from './names.ts';

export const specMainCrateName = crateNameSchema.parse('acme__http');
export const specInternalCrateName = crateNameSchema.parse('acme__http___codec');

// acme__http 1.2.0 with its internal crate codec, above acme__strings and core_text.
export const specArtifactEntryInputs: ArtifactEntryInputs = artifactEntryInputsSchema.parse({
  name: specMainCrateName,
  version: '1.2.0',
  compiler: buildSpecFoundationCompiler(),
  integrity: buildSpecIntegrity('a'),
  provenance: { proofSystem: { name: 'spec-prover', methodVersion: 1 }, ...specIntegrities },
  crates: [
    { name: specMainCrateName, dependencyNames: [specInternalCrateName, 'acme__strings'] },
    { name: specInternalCrateName, dependencyNames: [] },
  ],
  packagesBelow: {
    acme__strings: { version: '0.4.1', key: '1a'.repeat(32) },
    core_text: { version: '2.0.1', key: '2b'.repeat(32) },
  },
  generation: 1,
});

export const buildSpecArtifact = (crateName: CrateName, kind: ArtifactKind): ArtifactEntry['artifacts'][number] =>
{
  return {
    crateName: crateName,
    kind: kind,
    plain: { integrity: buildSpecIntegrity('d'), sizeBytes: 4000 },
    packed: { integrity: buildSpecIntegrity('e'), sizeBytes: 1000 },
  };
};

// Holds the required artifacts alone.
export const specArtifactEntry: ArtifactEntry = {
  formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
  kind: 'proof',
  key: artifactEntryKeySchema.parse('3c'.repeat(32)),
  inputs: specArtifactEntryInputs,
  artifacts: specArtifactEntryInputs.crates.flatMap((crate) =>
  {
    return requiredArtifactKinds.proof.map((kind) => buildSpecArtifact(crate.name, kind));
  }),
};

const [mainCrate, internalCrate] = specArtifactEntryInputs.crates;

if (mainCrate === undefined || internalCrate === undefined)
{
  throw new Error('The sample package has two crates.');
}

const buildInputsWithCrate = (name: string): ArtifactEntryInputs =>
{
  return {
    ...specArtifactEntryInputs,
    crates: [...specArtifactEntryInputs.crates, { name: crateNameSchema.parse(name), dependencyNames: [] }],
  };
};

const buildInputsWithInternalDependencies = (dependencyNames: string[]): ArtifactEntryInputs =>
{
  return {
    ...specArtifactEntryInputs,
    crates: [
      mainCrate,
      { ...internalCrate, dependencyNames: dependencyNames.map((name) => crateNameSchema.parse(name)) },
    ],
  };
};

// Each breaks one rule of the inputs, with a part of the message that names it.
export const brokenArtifactEntryInputs: { message: string; inputs: ArtifactEntryInputs; }[] = [
  { message: 'two crates have one name', inputs: buildInputsWithCrate(specInternalCrateName) },
  {
    message: 'the main crate of the package is missing',
    inputs: { ...specArtifactEntryInputs, crates: [internalCrate] },
  },
  {
    message: 'the package stands below itself',
    inputs: {
      ...specArtifactEntryInputs,
      packagesBelow: {
        ...specArtifactEntryInputs.packagesBelow,
        [specArtifactEntryInputs.name]: { version: specArtifactEntryInputs.version, key: specArtifactEntry.key },
      },
    },
  },
  { message: 'acme__json is no crate of the package', inputs: buildInputsWithCrate('acme__json') },
  { message: 'acme__json___codec is no crate of the package', inputs: buildInputsWithCrate('acme__json___codec') },
  {
    message: 'acme__http___codec names a dependency twice',
    inputs: buildInputsWithInternalDependencies(['core_text', 'core_text']),
  },
  {
    message: 'acme__http___codec depends on a crate that is neither of the package nor below it',
    inputs: buildInputsWithInternalDependencies(['acme__json']),
  },
  { message: 'generation', inputs: { ...specArtifactEntryInputs, generation: 0 } },
];
