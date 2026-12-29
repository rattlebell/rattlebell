import type { SourceFile } from './package-sources.ts';
import type { ProofFinding } from './proof-system.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { canShareSubject, findFindingSubject, isSubjectOf, listProofNamesWithSize } from './proof-names.ts';

const proofLines = [
  'from Rattle.std.specs.Lists use',
  '  ( length',
  '  )',
  '',
  '-- The capacity never shrinks.',
  'abbrev pub encode-loop-goal {𝓁} :',
  '    (g : _) → given.encode-loop-given {𝓁, _} g',
  'encode-loop-goal g = record {',
  '  lower = refl;',
  '}',
  'pub «open» : _',
  '«open» = refl',
  'mutual',
  '  even = refl',
];

const proofFile: SourceFile = {
  path: 'proofs/Lib.antt',
  language: 'antt',
  content: new TextEncoder().encode(proofLines.join('\n')),
};

const buildFinding = (fields: Partial<ProofFinding>): ProofFinding =>
{
  return {
    crateName: packageNameSchema.parse('acme__base'),
    message: 'nothing named `lower` is in scope',
    place: { path: 'proofs/Lib.antt', line: 1, column: 1 },
    proofName: null,
    isRefusal: true,
    ...fields,
  };
};

describe('findFindingSubject', () =>
{
  it('answers the function of a goal, whatever its place', () =>
  {
    expect(findFindingSubject(buildFinding({ proofName: 'encode' }), [])).toBe('encode');
  });

  it.each([
    { title: 'the import of its file', line: 2, subject: null },
    { title: 'a comment behind the import', line: 5, subject: null },
    { title: 'the type of a proof', line: 7, subject: 'encode-loop-goal' },
    { title: 'the body of a proof', line: 9, subject: 'encode-loop-goal' },
    { title: 'the bracket that closes a proof', line: 10, subject: 'encode-loop-goal' },
    { title: 'a proof whose name is a word of the language', line: 11, subject: 'open' },
    { title: 'the second line of that proof', line: 12, subject: 'open' },
    { title: 'a block of several proofs', line: 14, subject: null },
  ])('answers what the proof is called that an error stands in, for $title', (testCase) =>
  {
    const finding = buildFinding({ place: { path: 'proofs/Lib.antt', line: testCase.line, column: 1 } });

    expect(findFindingSubject(finding, [proofFile])).toBe(testCase.subject);
  });

  it.each([
    { title: 'a program beside the root', path: 'bins/serve/proofs/Lib.antt' },
    { title: 'an internal crate', path: 'crates/codec/proofs/Lib.antt' },
  ])('reads the proofs of $title too', ({ path }) =>
  {
    const finding = buildFinding({ place: { path: path, line: 9, column: 3 } });

    expect(findFindingSubject(finding, [{ ...proofFile, path: path }])).toBe('encode-loop-goal');
  });

  it.each([
    { title: 'an error of the whole crate', place: null },
    { title: 'an error in the code', place: { path: 'src/lib.rt', line: 9, column: 1 } },
    { title: 'an error in a spec', place: { path: 'specs/Lib.antt', line: 9, column: 1 } },
    { title: 'an error in a file that is not at hand', place: { path: 'proofs/Main.antt', line: 9, column: 1 } },
  ])('answers null for $title', (testCase) =>
  {
    const sources = [proofFile, { ...proofFile, path: 'specs/Lib.antt' }, { ...proofFile, path: 'src/lib.rt' }];

    expect(findFindingSubject(buildFinding({ place: testCase.place }), sources)).toBeNull();
  });
});

describe('listProofNamesWithSize', () =>
{
  it('names the function of each size a proof declares, and none whose size a proof only uses', () =>
  {
    const lines = [
      'from invariants use show-size',
      'abbrev pub eq-size {𝓁} : given.eq-size-type {𝓁}',
      'hash-size self _ =',
      '  size_of_value self.now',
      'eq = record { size = eq-size; }',
    ];
    const content = new TextEncoder().encode(lines.join('\n'));

    expect(listProofNamesWithSize([
      { ...proofFile, content: content },
      { ...proofFile, path: 'specs/Lib.antt', content: content },
    ])).toEqual(['eq', 'hash']);
  });
});

describe('isSubjectOf', () =>
{
  it.each([
    { subject: 'encode', proofName: 'encode', expected: true },
    { subject: 'encode-loop-goal', proofName: 'encode', expected: true },
    { subject: 'encode_all', proofName: 'encode', expected: false },
    { subject: 'encode', proofName: 'encode-loop', expected: false },
  ])('answers $expected for $subject of the function $proofName', (testCase) =>
  {
    expect(isSubjectOf(testCase.subject, testCase.proofName)).toBe(testCase.expected);
  });
});

describe('canShareSubject', () =>
{
  it.each([
    { left: 'codec', right: 'codec-encode', expected: true },
    { left: 'codec-encode', right: 'codec', expected: true },
    { left: 'codec-encode', right: 'codec-decode', expected: false },
  ])('answers $expected for $left and $right', (testCase) =>
  {
    expect(canShareSubject(testCase.left, testCase.right)).toBe(testCase.expected);
  });
});
