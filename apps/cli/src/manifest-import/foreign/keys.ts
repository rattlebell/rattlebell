import { listDroppedFields } from '@rattlebell/contract/known-values';
import { findOwnEntry } from '@rattlebell/contract/names';

import type { ForeignKey, ManifestKey } from './package.ts';

// The keys of one file that come near one of rattlebell.json, each with the keys above it, such as toolchain.rattle.
export type NearKeys = Record<string, ManifestKey>;

// What the tools call the proofs of a crate.
export const proofNearKeys: Record<string, ManifestKey> = { proved: 'proof', unproved: 'proof', axioms: 'proof' };

// Each of the keys below each of the holders.
export const buildNearKeys = (holders: string[], keys: Record<string, ManifestKey>): NearKeys =>
{
  return Object.fromEntries(holders.flatMap((holder) =>
  {
    return Object.entries(keys).map(([key, nearKey]) => [`${holder}.${key}`, nearKey]);
  }));
};

// The keys of the input the output of its schema lacks, at any depth.
export const listForeignKeys = (params: {
  file: string;
  input: unknown;
  output: unknown;
  nearKeys: NearKeys;
}): ForeignKey[] =>
{
  return listDroppedFields({ input: params.input, output: params.output, path: [] }).flatMap((fields) =>
  {
    return fields.keys.map((key) =>
    {
      const keyPath = [...fields.path, key].map(String).join('.');

      return {
        file: params.file,
        key: keyPath,
        value: fields.holder[key],
        nearKey: findOwnEntry(params.nearKeys, keyPath),
      };
    });
  });
};

export type KeyStatement = {
  file: string;
  key: string;
  value: string | null;
};

// Several files may state one field: the first one counts, and each that says something else is left to the user.
export const takeFirstStatement = (nearKey: ManifestKey, statements: KeyStatement[]): {
  value: string | null;
  overruledKeys: ForeignKey[];
} =>
{
  const stated = statements.filter((statement) => statement.value !== null);
  const value = stated[0]?.value ?? null;

  return {
    value: value,
    overruledKeys: stated
      .filter((statement) => statement.value !== value)
      .map((statement) =>
      {
        return { file: statement.file, key: statement.key, value: statement.value, nearKey: nearKey };
      }),
  };
};
