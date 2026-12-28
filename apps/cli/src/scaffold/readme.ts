import type { PackageName } from '@rattlebell/contract/names';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

type ReadmeWords = {
  // The lines of the block of commands that only this kind has, each with its line break.
  commandLines: string;
  // What the root file holds.
  rootContentText: string;
};

const readmeWords: Record<ProofCrate['kind'], ReadmeWords> = {
  library: {
    commandLines: '',
    rootContentText: 'its functions with their contracts',
  },
  program: {
    commandLines: 'bell run     # build the program and start it\n',
    rootContentText: '`main` and the functions it calls, with their contracts',
  },
};

export const buildReadmeText = (params: {
  name: PackageName;
  kind: ProofCrate['kind'];
  rootFilePath: string;
}): string =>
{
  const words = readmeWords[params.kind];

  return `# ${formatPackageDisplayName(params.name)}

A ${params.kind} in the language Rattle, whose functions are proved to keep their contracts.

## Work on it

[Install \`bell\`](${PRODUCTION_ORIGIN}/docs/install-the-cli), the package manager of Rattle, then run in this folder:

\`\`\`sh
bell prove   # show every open goal while you work
bell check   # prove everything and give the verdict
${words.commandLines}\`\`\`

- \`${params.rootFilePath}\` is the root file of the ${params.kind}: ${words.rootContentText}.
- \`${PROOFS_ROOT_PATH}\` is the root of the proofs. It sets a tactic that tries every goal nothing else answers.
`;
};
