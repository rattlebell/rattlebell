import { describe, expect, it } from 'vitest';

import type { SourceFunction } from '@rattlebell/proof-system/proof-system';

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

const findBody = (body: string): SourceFunction['body'] =>
{
  const startByte = Buffer.byteLength(text.slice(0, text.indexOf(body)));

  return { startByte: startByte, endByte: startByte + Buffer.byteLength(body) };
};

const SHAPE_TYPE = 'geometry::Shape';
const outer = buildSpecFunction('geometry::outer', { body: findBody(outerBody), resultType: SHAPE_TYPE });
const inner = buildSpecFunction('geometry::outer::inner', { body: findBody('{ 1 }') });
const sources = [
  { path: 'src/lib.rt', language: 'rattle' as const, content: content },
  {
    path: 'proofs/Lib.antt',
    language: 'antt' as const,
    content: new TextEncoder().encode('outer-inner-size = auto\n'),
  },
];

const listSpecMutants = (functions: SourceFunction[]): ReturnType<typeof listMutants> =>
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

  it('leaves nested bodies alone even when only their parent is selected and the functions are out of order', () =>
  {
    const other = { ...inner, place: { ...inner.place, path: 'src/other.rt' }, body: findBody('inner();') };
    const beyond = buildSpecFunction('geometry::last', { body: findBody('{ a }') });
    const nested = { ...inner, hasContract: false };
    const ownFunctions = [beyond, other, nested, buildSpecFunction('geometry::missing'), outer];
    const { mutants } = listMutants({ functions: [outer], ownFunctions: ownFunctions, sources: sources });

    expect(mutants.map((mutant) => mutant.original)).toEqual(['if a {\n  inner();\n}', 'a', 'inner();', '2']);
    expect(ownFunctions[0]).toBe(beyond);
  });

  it('keeps places in characters across files, repeated edits, line breaks and a step back in one file', () =>
  {
    const first = '{ 2 + /* é🙂 */ 3 }';
    const second = '{\r\n  4 + 5\r\n}';
    const a = '\uFEFFfn a() ' + first + '\r\n\r\nfn b() ' + second;
    const b = '// 🙂\nfn c() ' + first;
    const source = (path: string, value: string) => ({
      path: path,
      language: 'rattle' as const,
      content: new TextEncoder().encode(value),
    });
    const files = [source('src/a.rt', a), source('src/b.rt', b)];
    const build = (path: string, value: string, body: string, name: string) =>
    {
      const startByte = Buffer.byteLength(value.slice(0, value.indexOf(body)));

      return buildSpecFunction(name, {
        place: { path: path, line: 1, column: 1 },
        body: { startByte: startByte, endByte: startByte + Buffer.byteLength(body) },
      });
    };
    const earlier = build('src/a.rt', a, first, 'a');
    const later = build('src/a.rt', a, second, 'b');
    const other = build('src/b.rt', b, first, 'c');
    const functions = [later, earlier, other];
    const { mutants } = listMutants({ functions: functions, ownFunctions: functions, sources: files });

    expect(mutants).toHaveLength(15);

    for (const { place, range } of mutants)
    {
      const value = place.path === 'src/a.rt' ? a : b;
      const lines = Buffer.from(value).subarray(0, range.startByte).toString().split('\n');

      expect(place.line).toBe(lines.length);
      expect(place.column).toBe([...(lines.at(-1) ?? '')].length + 1);
    }
  });

  it('lists more changes in one body than a call can take as arguments', () =>
  {
    const count = 44_000;
    const bytes = new TextEncoder().encode(`{\n${'v + 1;\n'.repeat(count)}3\n}`);
    const source = { path: 'src/lib.rt', language: 'rattle' as const, content: bytes };
    const body = { startByte: 0, endByte: bytes.length };
    const functions = [buildSpecFunction('geometry::many', { body: body })];
    const { mutants } = listMutants({ functions: functions, ownFunctions: functions, sources: [source] });

    // A replacement of the body with each of 0 and 1, three edits per statement, and one last constant.
    expect(mutants).toHaveLength(2 + count * 3 + 1);
    expect(mutants.at(-1)).toMatchObject({ original: '3', place: { line: count + 2, column: 1 } });
  });

  it.each<{ reason: string; fields: Partial<SourceFunction>; }>([
    { reason: 'no-contract', fields: { hasContract: false, body: inner.body } },
    { reason: 'no-body', fields: {} },
    { reason: 'unreadable-body', fields: { body: { startByte: 0, endByte: 9 } } },
    { reason: 'unreadable-body', fields: { body: inner.body, place: { path: 'src/other.txt', line: 1, column: 1 } } },
    { reason: 'no-mutant', fields: { body: findBody('{ a }'), resultType: SHAPE_TYPE } },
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
