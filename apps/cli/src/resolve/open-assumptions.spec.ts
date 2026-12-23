import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';

import { findVerdictAssumptions } from './open-assumptions.ts';

const SPEC_CRATE_NAMES = ['hole_lib', 'ccall_lib', 'probe_app'].map((name) => packageNameSchema.parse(name));

describe('findVerdictAssumptions', () =>
{
  it('names every item of an extern "Rattle" block as the source spells it', () =>
  {
    // The text of a recorded run, with a second item in a module behind it.
    const text =
      `error: the program uses \`hole_lib::extern-claimed_two\`, which is declared in an \`extern "Rattle"\` block and which no crate defines

error: the program uses \`hole_lib::deep::extern-r#match\`, which is declared in an \`extern "Rattle"\` block and which no crate defines

found 2 errors
`;

    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([
      { kind: 'extern-item', name: 'hole_lib::claimed_two' },
      { kind: 'extern-item', name: 'hole_lib::deep::r#match' },
    ]);
  });

  it('names an item of a crate of the check as foreign, and one of the library of Rattle as unproved', () =>
  {
    // The text of a recorded run, with an item of the library of Rattle behind it.
    const text =
      `error: the program needs \`ccall_lib::getpid\`, which is foreign or which its crate's theorem leaves out

    \`ccall_lib\` uses it, and isn't sliced, so all of it counts

error: the program needs \`std::process::exit\`, which is foreign or which its crate's theorem leaves out

    \`ccall_lib\` uses it, and isn't sliced, so all of it counts

found 2 errors
`;

    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([
      { kind: 'foreign', name: 'ccall_lib::getpid' },
      { kind: 'unproved-module', name: 'std::process::exit' },
    ]);
  });

  it.each([
    '',
    'the linker gave up\n',
    'error: the program needs a foreign function hole_lib leaves open\n',
    "note: error: the program needs `ccall_lib::getpid`, which is foreign or which its crate's theorem leaves out\n",
  ])('names nothing for the text %j', (text) =>
  {
    expect(findVerdictAssumptions({ text: text, crateNames: SPEC_CRATE_NAMES })).toEqual([]);
  });
});
