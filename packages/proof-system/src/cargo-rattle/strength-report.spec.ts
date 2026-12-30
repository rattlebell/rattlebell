import { describe, expect, it } from 'vitest';

import { noPackagePrograms } from '../package/programs.ts';
import { buildSpecCrate, buildSpecInternalCrate } from '../proof-crate.fixtures.ts';
import { readStrengthEntry } from './strength-report.ts';
import { buildRootToolProject } from './tool-project.ts';

const toolProject = buildRootToolProject({
  crates: [
    buildSpecCrate('geometry'),
    buildSpecCrate('app', {
      dependencyNames: ['geometry'],
      internalCrates: { found: [buildSpecInternalCrate('app___codec')], faults: [] },
    }),
  ],
  programs: noPackagePrograms,
});

const base = {
  crate: 'app',
  function: 'twice',
  place: 'src/lib.rt:8',
  verdict: 'fixed',
  why: null,
  witness: null,
  on_purpose: null,
  total: false,
  seconds: null,
};
const witness = { inputs: 'v = 0', first: 'result = 1', second: 'result = 0' };
const loose = { ...base, verdict: 'loose', witness: witness };

describe('readStrengthEntry', () =>
{
  it('distinguishes a fixed result from a promise to terminate', () =>
  {
    expect(readStrengthEntry(toolProject, JSON.stringify(base))).toEqual({
      name: 'twice',
      verdict: 'fixed',
      place: { path: 'src/lib.rt', line: 8, column: 1 },
      total: false,
      markedLoose: null,
    });
  });

  it('keeps the checked pair of results and the reason for an intentional choice in a crate', () =>
  {
    const report = { ...loose, crate: 'app___codec', total: true, on_purpose: 'any digit' };

    expect(readStrengthEntry(toolProject, JSON.stringify(report))).toEqual({
      name: 'twice',
      verdict: 'loose',
      witness: witness,
      place: { path: 'crates/codec/src/lib.rt', line: 8, column: 1 },
      total: true,
      markedLoose: 'any digit',
    });
  });

  it('keeps the reason the question is open', () =>
  {
    const report = { ...base, verdict: 'open', why: 'no result' };

    expect(readStrengthEntry(toolProject, JSON.stringify(report))).toMatchObject({
      verdict: 'open',
      reason: 'no result',
    });
  });

  it.each([
    { title: 'a dependency', entry: { ...base, crate: 'geometry' } },
    { title: 'no such crate', entry: { ...base, crate: 'other' } },
    { title: 'another file', entry: { ...base, place: '../src/lib.rt:2' } },
    { title: 'another crate', entry: { ...base, place: 'dependencies/geometry/src/lib.rt:2' } },
    { title: 'a line missing', entry: { ...base, place: 'src/lib.rt' } },
    { title: 'line zero', entry: { ...base, place: 'src/lib.rt:0' } },
    { title: 'another answer', entry: { ...base, verdict: 'ok' } },
    { title: 'a missing witness', entry: { ...loose, witness: null } },
    { title: 'a missing outcome', entry: { ...loose, witness: { ...witness, second: '' } } },
    { title: 'a fixed answer with a witness', entry: { ...base, witness: witness } },
    { title: 'no reason', entry: { ...base, verdict: 'open' } },
    { title: 'an empty marker', entry: { ...loose, on_purpose: '  ' } },
  ])('refuses $title', ({ entry }) =>
  {
    expect(readStrengthEntry(toolProject, JSON.stringify(entry))).toBeNull();
  });
});
