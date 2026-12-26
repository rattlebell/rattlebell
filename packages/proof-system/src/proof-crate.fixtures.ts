import type { ProofCrate } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

export const buildSpecCrate = (
  name: string,
  fields: Partial<Omit<ProofCrate, 'name' | 'dependencyNames'>> & { dependencyNames?: string[]; } = {},
): ProofCrate =>
{
  return {
    version: versionSchema.parse('1.0.0'),
    kind: 'library',
    folderPath: `/packages/${name}`,
    rootFilePath: 'src/lib.rt',
    unprovedModules: [],
    axioms: [],
    ...fields,
    name: packageNameSchema.parse(name),
    dependencyNames: (fields.dependencyNames ?? []).map((dependencyName) => packageNameSchema.parse(dependencyName)),
  };
};
