import { describe, expect, it } from 'vitest';

import { buildSpecCrate, buildSpecInternalCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { buildSpecGoalsAnswer, specAcceptedAnswer, specOpenGoal } from '../testing/proof-system.ts';
import { listOpenProofsRootPaths, listProofsRootPaths } from './proofs-roots.ts';

const crate = buildSpecCrate('app', {
  internalCrates: { found: [buildSpecInternalCrate('app___codec'), buildSpecInternalCrate('app___code')], faults: [] },
});

describe('listProofsRootPaths', () =>
{
  it('answers the one of the main crate and one for each internal crate', () =>
  {
    expect(listProofsRootPaths(crate)).toEqual([
      'proofs/Lib.antt',
      'crates/codec/proofs/Lib.antt',
      'crates/code/proofs/Lib.antt',
    ]);
  });
});

describe('listOpenProofsRootPaths', () =>
{
  it.each([
    { title: 'the main crate', goalPaths: ['src/lib.rt'], paths: ['proofs/Lib.antt'] },
    { title: 'a program below bins/', goalPaths: ['bins/serve/src/main.rt'], paths: ['proofs/Lib.antt'] },
    {
      title: 'an internal crate whose name starts like another one',
      goalPaths: ['crates/codec/src/lib.rt'],
      paths: ['crates/codec/proofs/Lib.antt'],
    },
    {
      title: 'several crates, each once',
      goalPaths: ['crates/code/src/lib.rt', 'src/lib.rt', 'crates/code/src/net.rt'],
      paths: ['proofs/Lib.antt', 'crates/code/proofs/Lib.antt'],
    },
  ])('answers the file for the goals of $title', ({ goalPaths, paths }) =>
  {
    const goals = goalPaths.map((path) => ({ ...specOpenGoal, place: { ...specOpenGoal.place, path: path } }));

    expect(listOpenProofsRootPaths(crate, buildSpecGoalsAnswer(goals))).toEqual(paths);
  });

  it('answers none for an answer without an open goal', () =>
  {
    expect(listOpenProofsRootPaths(crate, specAcceptedAnswer)).toEqual([]);
  });
});
