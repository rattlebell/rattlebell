import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import type { ScaffoldFile } from './project-scaffold.ts';

import { crateRootFileNames } from '@rattlebell/proof-system/proof-project';
import { CODE_FOLDER_NAME } from '@rattlebell/proof-system/source-folders';

const buildDoubleText = (visibilityText: 'pub ' | ''): string =>
{
  return `// \`requires\` and \`ensures\` are the contract of the function: what a caller must hold, and what the caller gets.
${visibilityText}fn double(number: u8) -> u8
    requires { number < 128 }
    ensures { result ≡ number + number }
{
    number + number
}
`;
};

const MAIN_TEXT = `// A function that prints is \`#[unconfined]\`: no contract speaks for its output.
#[unconfined]
fn main() {
    println!("Twice 21 is {}.", double(21));
}
`;

const rootTexts: Record<ProofCrate['kind'], string> = {
  library: buildDoubleText('pub '),
  program: `${buildDoubleText('')}
${MAIN_TEXT}`,
};

export const buildRootFile = (kind: ProofCrate['kind']): ScaffoldFile =>
{
  return { path: `${CODE_FOLDER_NAME}/${crateRootFileNames[kind][0]}`, content: rootTexts[kind] };
};
