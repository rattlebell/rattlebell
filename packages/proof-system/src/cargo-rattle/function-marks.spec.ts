import { describe, expect, it } from 'vitest';

import { isForeignCode, readFunctionIo } from './function-marks.ts';

describe('readFunctionIo', () =>
{
  it.each([
    { title: 'none without a mark or a clause', unconfined: false, marks: [], clauseNames: [], io: 'none' },
    {
      title: 'none beside other marks and clauses',
      unconfined: false,
      marks: ['total'],
      clauseNames: [null, 'positive'],
      io: 'none',
    },
    { title: 'any by its own mark', unconfined: false, marks: ['total', 'unconfined'], clauseNames: [], io: 'any' },
    { title: 'that of a clause named io', unconfined: false, marks: [], clauseNames: [null, 'io'], io: 'contract' },
    { title: 'any by the default of its crate', unconfined: true, marks: [], clauseNames: ['positive'], io: 'any' },
    {
      title: 'that of a clause, which the default of its crate does not reach',
      unconfined: true,
      marks: [],
      clauseNames: ['io'],
      io: 'contract',
    },
    {
      title: 'any by its own mark beside a clause',
      unconfined: false,
      marks: ['unconfined'],
      clauseNames: ['io'],
      io: 'any',
    },
  ])('reads the IO of a function as $title', (testCase) =>
  {
    const io = readFunctionIo(
      { unconfined: testCase.unconfined },
      { marks: testCase.marks, clauses: testCase.clauseNames.map((name) => ({ name: name })) },
    );

    expect(io).toBe(testCase.io);
  });
});

describe('isForeignCode', () =>
{
  it.each([
    { implementation: 'written', isForeign: false },
    { implementation: 'required', isForeign: false },
    { implementation: 'foreign', isForeign: true },
    { implementation: 'linked', isForeign: true },
    { implementation: 'one-no-bell-knows', isForeign: true },
  ])('says of the implementation $implementation: $isForeign', (testCase) =>
  {
    expect(isForeignCode({ implementation: testCase.implementation })).toBe(testCase.isForeign);
  });
});
