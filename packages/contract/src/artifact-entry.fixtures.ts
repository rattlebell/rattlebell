import type { Artifact, ArtifactEntry, ArtifactEntryInputs, ArtifactKind } from './artifact-entry.ts';
import type { CrateName, PackageName } from './names.ts';

import {
  ARTIFACT_ENTRY_FORMAT_VERSION,
  artifactEntryInputsSchema,
  artifactEntryKeySchema,
  requiredArtifactKinds,
} from './artifact-entry.ts';
import { buildSpecFoundationCompiler } from './compilers.fixtures.ts';
import { buildSpecIntegrity, specIntegrities } from './listed-toolchains.fixtures.ts';
import { crateNameSchema } from './names.ts';
import { versionSchema } from './versions.ts';

export const specMainCrateName = crateNameSchema.parse('acme__http');
export const specInternalCrateName = crateNameSchema.parse('acme__http___codec');

// The one of acme__strings.
export const specPackageBelow: ArtifactEntryInputs['packagesBelow'][PackageName] = {
  version: versionSchema.parse('0.4.1'),
  key: artifactEntryKeySchema.parse('1a'.repeat(32)),
};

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
    acme__strings: specPackageBelow,
    core_text: { version: '2.0.1', key: '2b'.repeat(32) },
  },
  generation: 1,
});

export const buildSpecArtifact = (crateName: CrateName, kind: ArtifactKind): Artifact =>
{
  return {
    crateName: crateName,
    kind: kind,
    plain: { integrity: buildSpecIntegrity('d'), sizeBytes: 4000 },
    packed: { integrity: buildSpecIntegrity('e'), sizeBytes: 1000 },
  };
};

// Holds the required artifacts alone.
export const buildSpecArtifactEntry = (inputs: ArtifactEntryInputs): ArtifactEntry =>
{
  return {
    formatVersion: ARTIFACT_ENTRY_FORMAT_VERSION,
    kind: 'proof',
    key: artifactEntryKeySchema.parse('3c'.repeat(32)),
    inputs: inputs,
    artifacts: inputs.crates.flatMap((crate) =>
    {
      return requiredArtifactKinds.proof.map((kind) => buildSpecArtifact(crate.name, kind));
    }),
  };
};

export const specArtifactEntry = buildSpecArtifactEntry(specArtifactEntryInputs);

// No input of a key and no field of the format.
export const specUnknownFields = {
  folderPath: '/home/somebody/project',
  toolchainPath: '/opt/toolchain',
  threadCount: 8,
  startedAt: '2026-12-21T09:00:00.000Z',
};

// The sample inputs with the unknown fields in each object, at every depth.
export const buildInputsWithUnknownFields = (): ArtifactEntryInputs =>
{
  const { compiler, provenance, crates, packagesBelow } = specArtifactEntryInputs;

  return {
    ...specArtifactEntryInputs,
    ...specUnknownFields,
    compiler: { ...compiler, ...specUnknownFields },
    provenance: {
      ...provenance,
      ...specUnknownFields,
      proofSystem: { ...provenance.proofSystem, ...specUnknownFields },
    },
    crates: crates.map((crate) => ({ ...crate, ...specUnknownFields })),
    packagesBelow: Object.fromEntries(
      Object.entries(packagesBelow).map(([name, entry]) => [name, { ...entry, ...specUnknownFields }]),
    ),
  };
};

export const buildInputsWithCrate = (name: string): ArtifactEntryInputs =>
{
  return {
    ...specArtifactEntryInputs,
    crates: [...specArtifactEntryInputs.crates, { name: crateNameSchema.parse(name), dependencyNames: [] }],
  };
};

export const buildInputsWithInternalDependencies = (dependencyNames: string[]): ArtifactEntryInputs =>
{
  return {
    ...specArtifactEntryInputs,
    crates: specArtifactEntryInputs.crates.map((crate) =>
    {
      return crate.name === specInternalCrateName
        ? { ...crate, dependencyNames: dependencyNames.map((name) => crateNameSchema.parse(name)) }
        : crate;
    }),
  };
};

// Each breaks one rule of the inputs, with a part of the message that names it.
export const brokenArtifactEntryInputs: { message: string; inputs: ArtifactEntryInputs; }[] = [
  { message: 'two crates have one name', inputs: buildInputsWithCrate(specInternalCrateName) },
  {
    message: 'the main crate of the package is missing',
    inputs: {
      ...specArtifactEntryInputs,
      crates: specArtifactEntryInputs.crates.filter((crate) => crate.name !== specMainCrateName),
    },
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
