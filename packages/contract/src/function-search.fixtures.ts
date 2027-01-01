import type { z } from 'zod';

import type { FoundFunction } from './routes/search.ts';

import { foundFunctionSchema } from './routes/search.ts';

export type SpecFoundFunctionFields = Partial<z.input<typeof foundFunctionSchema>>;

// Of the newest version of its package, which nobody deprecated, with two findings and a proved contract, of whose three
// clauses the answer holds one.
export const buildSpecFoundFunction = (fields: SpecFoundFunctionFields = {}): FoundFunction =>
{
  return foundFunctionSchema.parse({
    compilerPath: 'acme__shapes::sort::sort_values',
    path: 'acme__shapes::sort::sort_values',
    name: 'sort_values',
    place: { path: 'src/sort.rt', line: 12, column: 1 },
    signature: 'pub fn sort_values(values: &mut Vec<u32>)',
    docComment: 'Sorts the values in place.\nEqual ones keep their order.',
    isComplete: true,
    package: {
      name: 'acme__shapes',
      latestVersion: '1.0.0',
      latestVersionCheckState: 'accepted',
      isLatestVersionDeprecated: false,
    },
    version: '1.0.0',
    contract: {
      standing: 'proved',
      clauseCount: 3,
      clauses: [{ keyword: 'ensures', name: 'sorted', text: 'is_sorted(values)' }],
    },
    findings: [{ claim: 'never-panics', state: 'proved' }, { claim: 'terminates', state: 'refuted' }],
    ...fields,
  });
};
