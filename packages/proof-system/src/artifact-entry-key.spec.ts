import type { ArtifactEntryInputs, ArtifactEntryKey } from '@rattlebell/contract/artifact-entry';
import type { CrateName } from '@rattlebell/contract/names';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { artifactEntryKeySchema } from '@rattlebell/contract/artifact-entry';
import {
  brokenArtifactEntryInputs,
  buildInputsWithCrate,
  buildInputsWithInternalDependencies,
  buildInputsWithUnknownFields,
  specArtifactEntryInputs,
  specPackageBelow,
} from '@rattlebell/contract/artifact-entry.fixtures';
import {
  buildSpecAnthropicCompiler,
  buildSpecFoundationCompiler,
  SPEC_ANTHROPIC_COMMIT,
  SPEC_FOUNDATION_COMMIT,
} from '@rattlebell/contract/compilers.fixtures';
import { buildSpecIntegrity } from '@rattlebell/contract/listed-toolchains.fixtures';
import { crateNameSchema, packageNameSchema } from '@rattlebell/contract/names';
import { integrityToHexDigest, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { computeArtifactEntryKey } from './artifact-entry-key.ts';

const computeKey = (inputs: ArtifactEntryInputs): ArtifactEntryKey =>
{
  const key = computeArtifactEntryKey('proof', inputs);

  if (!key.success)
  {
    throw new Error(`The inputs of the spec have no key: ${key.error}`);
  }

  return key.value;
};

const specKey = computeKey(specArtifactEntryInputs);

const stringsName = packageNameSchema.parse('acme__strings');

type Provenance = ArtifactEntryInputs['provenance'];

type InputChange = Partial<ArtifactEntryInputs>;

// The distribution decides whether a compiler has a version, so the change of the one takes the other along.
const compilerChanges: Record<keyof ArtifactEntryInputs['compiler'], ArtifactEntryInputs['compiler']> = {
  distribution: buildSpecAnthropicCompiler(SPEC_FOUNDATION_COMMIT),
  version: buildSpecFoundationCompiler('0.1.0-preview.4'),
  commit: buildSpecFoundationCompiler(undefined, SPEC_ANTHROPIC_COMMIT),
  target: { ...buildSpecFoundationCompiler(), target: 'aarch64-darwin' },
};

const proofSystemChanges: Record<keyof Provenance['proofSystem'], Partial<Provenance['proofSystem']>> = {
  name: { name: 'other-prover' },
  methodVersion: { methodVersion: 2 },
};

const provenanceChanges: Record<keyof Provenance, Partial<Provenance>[]> = {
  proofSystem: Object.values(proofSystemChanges).map((change) =>
  {
    return { proofSystem: { ...specArtifactEntryInputs.provenance.proofSystem, ...change } };
  }),
  compilerIntegrity: [{ compilerIntegrity: buildSpecIntegrity('x') }],
  buildIntegrity: [{ buildIntegrity: buildSpecIntegrity('x') }],
  proofKitIntegrity: [{ proofKitIntegrity: buildSpecIntegrity('x') }],
};

const renameCrate = (name: CrateName): CrateName =>
{
  return crateNameSchema.parse(name.replace('acme__http', 'acme__https'));
};

const inputChanges: Record<keyof ArtifactEntryInputs, InputChange[]> = {
  // The crates bear the name of their package.
  name: [
    {
      name: packageNameSchema.parse('acme__https'),
      crates: specArtifactEntryInputs.crates.map((crate) =>
      {
        return { name: renameCrate(crate.name), dependencyNames: crate.dependencyNames.map(renameCrate) };
      }),
    },
  ],
  version: [{ version: versionSchema.parse('1.2.1') }],
  compiler: Object.values(compilerChanges).map((compiler) => ({ compiler: compiler })),
  integrity: [{ integrity: buildSpecIntegrity('x') }],
  provenance: Object.values(provenanceChanges).flat().map((change) =>
  {
    return { provenance: { ...specArtifactEntryInputs.provenance, ...change } };
  }),
  crates: [buildInputsWithCrate('acme__http___wire'), buildInputsWithInternalDependencies([stringsName])],
  packagesBelow: [
    { [stringsName]: { ...specPackageBelow, version: versionSchema.parse('0.4.2') } },
    { [stringsName]: { ...specPackageBelow, key: artifactEntryKeySchema.parse('4d'.repeat(32)) } },
    { [packageNameSchema.parse('acme__json')]: specPackageBelow },
  ].map((change) => ({ packagesBelow: { ...specArtifactEntryInputs.packagesBelow, ...change } })),
  generation: [{ generation: 2 }],
};

// The fields of each object at every depth in reverse, and each array as it is.
const reverseFields = <T>(value: T): T =>
{
  if (Array.isArray(value))
  {
    // map widens the array to unknown entries; each keeps its type.
    return value.map((entry: unknown) => reverseFields(entry)) as T;
  }

  if (typeof value !== 'object' || value === null)
  {
    return value;
  }

  const entries = Object.entries(value).map(([name, field]) => [name, reverseFields<unknown>(field)]);

  // Object.fromEntries forgets the names of the fields, which are the same.
  return Object.fromEntries(entries.toReversed()) as T;
};

describe('computeArtifactEntryKey', () =>
{
  it('answers the SHA-256 of one fixed text', () =>
  {
    const text = [
      '{"formatVersion":1,"kind":"proof","name":"acme__http","version":"1.2.0",',
      '"compiler":{"distribution":"rattle-foundation","version":"0.1.0-preview.3",',
      '"commit":"5e4eded2ac5599c3f13a62d70219694c4853e85e","target":"x86_64-linux"},',
      '"integrity":"sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA=",',
      '"provenance":{"proofSystem":{"name":"spec-prover","methodVersion":1},',
      '"compilerIntegrity":"sha256-ccccccccccccccccccccccccccccccccccccccccccA=",',
      '"buildIntegrity":"sha256-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbA=",',
      '"proofKitIntegrity":"sha256-ppppppppppppppppppppppppppppppppppppppppppA="},',
      '"crates":[{"name":"acme__http","dependencyNames":["acme__http___codec","acme__strings"]},',
      '{"name":"acme__http___codec","dependencyNames":[]}],',
      '"packagesBelow":[["acme__strings",{"version":"0.4.1",',
      '"key":"1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a"}],',
      '["core_text",{"version":"2.0.1",',
      '"key":"2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b"}]],',
      '"generation":1}',
    ].join('');

    expect(specKey).toBe(integrityToHexDigest(computeIntegrity(new TextEncoder().encode(text))));
    expect(specKey).toBe('4950578483108320ab1a4a4a4fe540a4a375453892c6cb0215bbbb7c90ab802f');
  });

  it('answers another key for a change of each input', () =>
  {
    const changedKeys = Object.values(inputChanges).flat().map((change) =>
    {
      return computeKey({ ...specArtifactEntryInputs, ...change });
    });
    const keys = [specKey, ...changedKeys];

    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each([
    {
      case: 'crates',
      inputs: { ...specArtifactEntryInputs, crates: specArtifactEntryInputs.crates.toReversed() },
    },
    {
      case: 'dependencies',
      inputs: {
        ...specArtifactEntryInputs,
        crates: specArtifactEntryInputs.crates.map((crate) =>
        {
          return { ...crate, dependencyNames: crate.dependencyNames.toReversed() };
        }),
      },
    },
    {
      case: 'packages below',
      inputs: {
        ...specArtifactEntryInputs,
        packagesBelow: Object.fromEntries(Object.entries(specArtifactEntryInputs.packagesBelow).toReversed()),
      },
    },
    { case: 'fields of each object', inputs: reverseFields(specArtifactEntryInputs) },
  ])('answers the same key for another order of the $case', (testCase) =>
  {
    expect(JSON.stringify(testCase.inputs)).not.toBe(JSON.stringify(specArtifactEntryInputs));
    expect(computeKey(testCase.inputs)).toBe(specKey);
  });

  it('answers the same key with values beside the inputs that are none, at every depth', () =>
  {
    expect(computeKey(buildInputsWithUnknownFields())).toBe(specKey);
  });

  it.each(brokenArtifactEntryInputs)('refuses inputs where $message', (testCase) =>
  {
    const key = computeArtifactEntryKey('proof', testCase.inputs);

    expect(key.success ? null : key.error).toContain(testCase.message);
  });
});
