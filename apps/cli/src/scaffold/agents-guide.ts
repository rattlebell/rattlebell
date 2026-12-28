import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import { LOCKFILE_FILE_NAME } from '@rattlebell/contract/lockfile';
import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { PROOFS_ROOT_PATH } from '@rattlebell/proof-system/proofs-root';

// The lines of the list of commands that only this kind has, each with its line break.
const kindCommandLines: Record<ProofCrate['kind'], string> = {
  library: '',
  program: '- `bell run` builds the program and starts it.\n',
};

export const buildAgentsGuideText = (kind: ProofCrate['kind']): string =>
{
  const ownCommandLines = kindCommandLines[kind];

  return `# Working on this package

This package is written in Rattle, whose functions carry contracts the compiler proves. \`bell\` is its package manager.

## Commands

- \`bell prove\` shows every open goal. Run it while you work; it gives no verdict.
- \`bell check\` proves the package and its dependencies and gives the verdict. Run it last: the work is done when it accepts every package.
- \`bell build\` compiles and proves nothing.
- \`bell test\` runs the tests. One that passes shows the code right for the inputs it tries, and proves nothing.
- \`bell fmt\` formats the sources. Run it before you commit.
${ownCommandLines}- \`bell add <name>\` and \`bell remove <name>\` change the dependencies and install them. \`bell install\` installs what \`rattlebell.json\` names, such as after a pull.
- \`bell <command> --help\` shows the usage and the options of a command.
- \`--json\` prints the outcome of any command as one line of JSON on stdout.

## Contracts and proofs

- A contract stands in \`requires\` and \`ensures\` between the signature and the body of a function. It writes \`≡\` where code writes \`==\`.
- Never weaken a contract to get a proof through: fix the code, or prove the goal.
- \`${PROOFS_ROOT_PATH}\` sets a tactic that tries every goal. Where it finds no proof, write the answer to the goal in \`proofs/\`, as ${PRODUCTION_ORIGIN}/docs/proving explains.

## Rules

- An error of \`bell\` names its \`fix\`: do that.
- Never edit \`${LOCKFILE_FILE_NAME}\` or anything in \`.rattlebell/\` by hand. Commit \`${LOCKFILE_FILE_NAME}\`, and never \`.rattlebell/\`.
- \`bell add --unsafe\`, \`bell add --allow-failed-proof\`, and \`bell publish\` are the decision of the user. Ask before you run one.

The index of the docs, for more: ${PRODUCTION_ORIGIN}/llms.txt
`;
};
