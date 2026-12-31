import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  buildClosedSchema,
  buildKnownKindListSchema,
  buildKnownKindSchema,
  buildKnownListSchema,
  buildKnownValueSchema,
  buildUnknownNameSchema,
  listDroppedFields,
} from './known-values.ts';

const shapeSchema = z.object({ kind: z.enum(['circle', 'square']), sizeMm: z.number() });
const markerSchema = shapeSchema.pick({ kind: true });

const circle = { kind: 'circle', sizeMm: 4 };
const square = { kind: 'square', sizeMm: 9 };

describe('buildKnownValueSchema', () =>
{
  const documentSchema = z.object({ shape: buildKnownValueSchema({ value: shapeSchema, marker: markerSchema }) });

  it('keeps a value of a kind it knows', () =>
  {
    expect(documentSchema.parse({ shape: circle })).toEqual({ shape: circle });
  });

  it.each([
    ['a kind it does not know', { shape: { kind: 'triangle', edges: 3 } }],
    ['a value without a kind', { shape: { sizeMm: 4 } }],
    ['no value', {}],
  ])('reads %s as null', (_, document) =>
  {
    expect(documentSchema.parse(document)).toEqual({ shape: null });
  });

  it('refuses a malformed value of a kind it knows, and names its place', () =>
  {
    const parsed = documentSchema.safeParse({ shape: { kind: 'circle', sizeMm: 'four' } });

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['shape', 'sizeMm']]);
  });
});

describe('buildKnownKindSchema', () =>
{
  const outlineSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('circle'), radiusMm: z.number() }),
    z.object({ kind: z.literal('square'), edgeMm: z.number() }),
  ]);
  const documentSchema = z.object({ outline: buildKnownKindSchema(outlineSchema) });

  it.each([
    { kind: 'circle', radiusMm: 4 },
    { kind: 'square', edgeMm: 9 },
  ])('keeps a value of the kind $kind, which an option names', (outline) =>
  {
    expect(documentSchema.parse({ outline: outline })).toEqual({ outline: outline });
  });

  it.each([{ kind: 'triangle', edges: 3 }, null])('reads %j, which no option names, as null', (outline) =>
  {
    expect(documentSchema.parse({ outline: outline })).toEqual({ outline: null });
  });

  it('refuses a malformed value of a kind an option names', () =>
  {
    expect(documentSchema.safeParse({ outline: { kind: 'circle', edgeMm: 9 } }).success).toBe(false);
  });
});

describe('buildKnownListSchema', () =>
{
  const listSchema = buildKnownListSchema({ entry: shapeSchema, marker: markerSchema });

  it('drops the entries of a kind it does not know, and keeps the order of the others', () =>
  {
    expect(listSchema.parse([{ kind: 'triangle' }, square, null, circle])).toEqual([square, circle]);
  });

  it('refuses a malformed entry of a kind it knows, and names its place in the list as sent', () =>
  {
    const parsed = listSchema.safeParse([{ kind: 'triangle' }, { kind: 'square' }]);

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([[1, 'sizeMm']]);
  });

  it('refuses a value that is no list', () =>
  {
    expect(listSchema.safeParse(null).success).toBe(false);
  });
});

describe('buildUnknownNameSchema', () =>
{
  const unknownNameSchema = buildUnknownNameSchema(['circle', 'square']);

  it.each(['triangle', 'circle.half', 'x86_64-linux', '2d', 'k'.repeat(64)])('takes the unknown name %s', (name) =>
  {
    expect(unknownNameSchema.safeParse(name).success).toBe(true);
  });

  it.each(['circle', 'square', '', 'A', 'a b', 'a/b', '../a', '.a', 'a.', 'a..b', 'k'.repeat(65), 1, null])(
    'refuses %j, which it knows or which is no name',
    (value) =>
    {
      expect(unknownNameSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('buildKnownKindListSchema', () =>
{
  const listSchema = buildKnownKindListSchema({ entry: shapeSchema, maxCount: 3 });

  it('drops the entries of a well-formed kind it does not know, and keeps the order of the others', () =>
  {
    expect(listSchema.parse([{ kind: 'triangle', edges: 3 }, square, circle])).toEqual([square, circle]);
  });

  it.each([
    { case: 'a kind that is no name', entry: { ...circle, kind: '../circle' }, path: [1, 'kind'] },
    { case: 'no kind', entry: { sizeMm: 4 }, path: [1, 'kind'] },
    { case: 'a known kind and a malformed field', entry: { kind: 'circle', sizeMm: 'four' }, path: [1, 'sizeMm'] },
    { case: 'no object', entry: null, path: [1] },
  ])('refuses an entry with $case, and names its place in the list as sent', (testCase) =>
  {
    const parsed = listSchema.safeParse([{ kind: 'triangle' }, testCase.entry]);

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([testCase.path]);
  });

  it('counts the entries it drops', () =>
  {
    expect(listSchema.safeParse([circle, square, { kind: 'triangle' }, { kind: 'triangle' }]).success).toBe(false);
  });
});

describe('buildClosedSchema', () =>
{
  const drawingSchema = z.object({
    frame: shapeSchema,
    shapes: z.array(shapeSchema),
    layers: z.record(z.string(), shapeSchema),
    title: z.string().optional(),
  });
  const closedSchema = buildClosedSchema(drawingSchema);
  const drawing = { frame: square, shapes: [circle, square], layers: { front: circle } };

  it.each([
    { case: 'without its optional field', value: drawing },
    { case: 'with its optional field', value: { ...drawing, title: 'Plan' } },
    { case: 'with other keys in its record', value: { ...drawing, layers: { back: square, toString: circle } } },
  ])('keeps a value $case unchanged', (testCase) =>
  {
    expect(closedSchema.parse(testCase.value)).toStrictEqual(testCase.value);
  });

  it.each([
    { case: 'at the root', value: { ...drawing, color: 'red' }, path: [] },
    { case: 'in a nested object', value: { ...drawing, frame: { ...square, color: 'red' } }, path: ['frame'] },
    {
      case: 'in an entry of an array',
      value: { ...drawing, shapes: [circle, { ...square, color: 'red' }] },
      path: ['shapes', 1],
    },
    {
      case: 'in a value of a record',
      value: { ...drawing, layers: { front: { ...circle, color: 'red' } } },
      path: ['layers', 'front'],
    },
  ])('refuses an unknown field $case, and names it and its place', (testCase) =>
  {
    expect(closedSchema.safeParse(testCase.value).error?.issues).toEqual([
      { code: 'unrecognized_keys', keys: ['color'], path: testCase.path, message: 'Unrecognized key: "color"' },
    ]);
  });

  it('reports for a malformed value the faults of the schema alone', () =>
  {
    const malformed = { ...drawing, frame: { kind: 'circle', sizeMm: 'four', color: 'red' } };

    expect(closedSchema.safeParse(malformed).error?.issues).toEqual(drawingSchema.safeParse(malformed).error?.issues);
  });
});

describe('listDroppedFields', () =>
{
  it('names the object of the input that holds each dropped field as its holder', () =>
  {
    const frame = { ...square, color: 'red' };
    const input = { frame: frame, color: 'red' };
    const output = { frame: shapeSchema.parse(frame) };

    expect(listDroppedFields({ input: input, output: output, path: [] })).toEqual([
      { path: [], holder: input, keys: ['color'] },
      { path: ['frame'], holder: frame, keys: ['color'] },
    ]);
  });
});
