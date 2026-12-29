import { describe, expect, it } from 'vitest';

import { crateRootFilePaths, isCrateSourcePath } from './source-folders.ts';

describe('crateRootFilePaths', () =>
{
  it('lists the root files of a library before those of a program', () =>
  {
    expect(crateRootFilePaths).toEqual(['src/lib.rt', 'src/lib.rs', 'src/main.rt', 'src/main.rs']);
  });
});

describe('isCrateSourcePath', () =>
{
  it.each([
    'src/lib.rt',
    'src/shapes/square.rt',
    'src/shapes/lib.rt',
    'src/square.rs',
    'src/usage.md',
    'src/shapes/table.json',
    'src/lib.antt',
    'src/.banner',
    'specs/Square.antt',
    'lemmas/Square.antt',
    'proofs/shapes/Square.antt',
  ])('takes %s', (relativePath) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(true);
  });

  it.each([
    'src/main.rt',
    'src/lib.rs',
    'specs/MODULE.bazel',
    'proofs/lib.rt',
    'proofs/notes.md',
    'Rattle.json',
    'rattlebell.json',
    'usage.md',
    'BUILD.bazel',
    'tests/lib.rt',
    'srcs/square.rt',
    'proofs/.Draft.antt',
  ])('leaves out %s', (relativePath) =>
  {
    expect(isCrateSourcePath({ rootFilePath: 'src/lib.rt' }, relativePath)).toBe(false);
  });
});

