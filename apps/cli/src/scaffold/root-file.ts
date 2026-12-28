import type { ProofCrate } from '@rattlebell/proof-system/proof-system';

import type { ScaffoldFile } from './project-scaffold.ts';

const LIBRARY_ROOT_TEXT =
  `// \`requires\` and \`ensures\` are the contract of the function: what a caller must hold, and what the caller gets.
pub fn double(number: u8) -> u8
    requires { number < 128 }
    ensures { result ≡ number + number }
{
    number + number
}
`;

const PROGRAM_ROOT_TEXT =
  `// \`requires\` and \`ensures\` are the contract of the function: what a caller must hold, and what the caller gets.
fn double(number: u8) -> u8
    requires { number < 128 }
    ensures { result ≡ number + number }
{
    number + number
}

// A function that prints is \`#[unconfined]\`: no contract speaks for its output.
#[unconfined]
fn main() {
    println!("Twice 21 is {}.", double(21));
}
`;

export const rootFiles: Record<ProofCrate['kind'], ScaffoldFile> = {
  library: { path: 'src/lib.rt', content: LIBRARY_ROOT_TEXT },
  program: { path: 'src/main.rt', content: PROGRAM_ROOT_TEXT },
};
