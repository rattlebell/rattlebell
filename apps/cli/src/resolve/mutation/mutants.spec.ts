import { describe, expect, it } from 'vitest';

import type { FunctionContract } from '@rattlebell/proof-system/proof-system';

import { buildSpecFunction, buildSpecMutant } from './mutant.fixtures.ts';
import { listMutants, orderMutants, plantMutants } from './mutants.ts';

const outerBody = `{ /* 😀 é */ fn inner() { 1 } if a {
  inner();
} 2 }`;
const text = `// Größe 😀
fn outer() ${outerBody}
fn last() { a }
`;
const content = new TextEncoder().encode(text);

const findBody = (body: string): FunctionContract['body'] =>
{
  const startByte = Buffer.byteLength(text.slice(0, text.indexOf(body)));

  return { startByte: startByte, endByte: startByte + Buffer.byteLength(body) };
};

const resultType = { written: 'Shape', resolved: 'geometry::Shape' };
const outer = buildSpecFunction('geometry::outer', { body: findBody(outerBody), resultType: resultType });
const inner = buildSpecFunction('geometry::outer::inner', { body: findBody('{ 1 }') });
const sources = [
  { path: 'src/lib.rt', language: 'rattle' as const, content: content },
  {
    path: 'proofs/Lib.antt',
    language: 'antt' as const,
    content: new TextEncoder().encode('outer-inner-size = auto\n'),
  },
];

const listSpecMutants = (functions: FunctionContract[]): ReturnType<typeof listMutants> =>
{
  return listMutants({ functions: functions, ownFunctions: [outer, inner], sources: sources });
};

describe('listMutants', () =>
{
  it('counts a place in characters and a range in bytes, and leaves the function inside to itself', () =>
  {
    const { mutants, unmutatedFunctions } = listSpecMutants([outer, inner]);

    expect(unmutatedFunctions).toEqual([]);
    expect(mutants.map(({ mutatedFunction, place, original, replacement }) =>
    {
      return [mutatedFunction.path, `${place.line}:${place.column}`, original, replacement];
    })).toEqual([
      ['geometry::outer', '2:41', 'if a {\n  inner();\n}', ''],
      ['geometry::outer', '2:44', 'a', '!(a)'],
      ['geometry::outer', '3:3', 'inner();', ''],
      ['geometry::outer', '4:3', '2', '3'],
      ['geometry::outer::inner', '2:35', '{ 1 }', '{ 0 }'],
      ['geometry::outer::inner', '2:37', '1', '2'],
    ]);

    for (const { range, original } of mutants)
    {
      expect(new TextDecoder().decode(content.subarray(range.startByte, range.endByte))).toBe(original);
    }

    const sizedPaths = mutants
      .filter((mutant) => mutant.mutatedFunction.hasSizeProof)
      .map((mutant) => mutant.mutatedFunction.path);

    expect(new Set(sizedPaths)).toEqual(new Set(['geometry::outer::inner']));
  });

  it('takes the body of a main without a written type for one that answers nothing', () =>
  {
    const main = buildSpecFunction('geometry::main', {
      body: findBody('{ a }'),
      resultType: { written: null, resolved: 'u8' },
    });

    expect(listSpecMutants([main]).mutants).toMatchObject([{ original: '{ a }', replacement: '{}' }]);
  });

  it.each<{ reason: string; fields: Partial<FunctionContract>; }>([
    { reason: 'no-contract', fields: { clauses: [], body: inner.body } },
    { reason: 'no-body', fields: { clauses: [], isComplete: false } },
    { reason: 'unreadable-body', fields: { body: { startByte: 0, endByte: 9 } } },
    { reason: 'unreadable-body', fields: { body: inner.body, place: { path: 'src/other.txt', line: 1, column: 1 } } },
    { reason: 'no-mutant', fields: { body: findBody('{ a }'), resultType: resultType } },
  ])('gives $reason as the cause for none', ({ reason, fields }) =>
  {
    const listed = listSpecMutants([buildSpecFunction('geometry::f', fields)]);

    expect(listed).toMatchObject({ mutants: [], unmutatedFunctions: [{ path: 'geometry::f', reason: reason }] });
  });
});

describe('orderMutants', () =>
{
  it('takes one mutant of each function, then the next of each', () =>
  {
    const [a1, a2, a3] = [buildSpecMutant('a', 1), buildSpecMutant('a', 2), buildSpecMutant('a', 3)];
    const [b1, c1, c2] = [buildSpecMutant('b', 4), buildSpecMutant('c', 5), buildSpecMutant('c', 6)];

    expect(orderMutants([a1, a2, a3, b1, c1, c2])).toEqual([a1, b1, c1, a2, c2, a3]);
  });
});

describe('plantMutants', () =>
{
  it('plants mutants in any order and keeps the number of each later line', () =>
  {
    const { mutants } = listSpecMutants([outer]);
    const [removedIf, , , number] = mutants;
    const planted = plantMutants(content, [number, removedIf].filter((mutant) => mutant !== undefined));

    expect(new TextDecoder().decode(planted)).toBe(`// Größe 😀
fn outer() { /* 😀 é */ fn inner() { 1 } ${'\n\n'} 3 }
fn last() { a }
`);
    expect(plantMutants(content, [])).toEqual(Buffer.from(content));
  });
});
