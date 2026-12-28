import type { PackageName } from '@rattlebell/contract/names';
import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

type ReadmeWords = {
  sentence: string;
  // The lines of the block of commands that only this kind has, each with its line break.
  commandLines: string;
  rootText: string;
};

const readmeWords: Record<ProofCrate['kind'], ReadmeWords> = {
  library: {
    sentence: 'A library in the language Rattle, whose functions are proved to keep their contracts.',
    commandLines: '',
    rootText: 'the root file of the library: its functions with their contracts',
  },
  program: {
    sentence: 'A program in the language Rattle, whose functions are proved to keep their contracts.',
    commandLines: 'bell run     # build the program and start it\n',
    rootText: 'the root file of the program: `main` and the functions it calls, with their contracts',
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

${words.sentence}

## Work on it

[Install \`bell\`](${PRODUCTION_ORIGIN}/docs/install-the-cli), the package manager of Rattle, then run in this folder:

\`\`\`sh
bell prove   # show every open goal while you work
bell check   # prove everything and give the verdict
${words.commandLines}\`\`\`

- \`${params.rootFilePath}\` is ${words.rootText}.
- \`${PROOFS_ROOT_PATH}\` is the root of the proofs. It sets a tactic that tries every goal nothing else answers.
`;
};
