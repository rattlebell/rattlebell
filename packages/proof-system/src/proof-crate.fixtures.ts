import type { ProofCrate } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

export const buildSpecCrate = (params: {
  name: string;
  folderPath: string;
  // Left out, a library.
  kind?: ProofCrate['kind'];
  // Left out, none.
  dependencyNames?: string[];
}): ProofCrate =>
{
  const kind = params.kind ?? 'library';

  return {
    name: packageNameSchema.parse(params.name),
    version: versionSchema.parse('1.0.0'),
    kind: kind,
    folderPath: params.folderPath,
    rootFilePath: kind === 'program' ? 'src/main.rt' : 'src/lib.rt',
    dependencyNames: (params.dependencyNames ?? []).map((name) => packageNameSchema.parse(name)),
    unprovedModules: [],
    axioms: [],
  };
};
