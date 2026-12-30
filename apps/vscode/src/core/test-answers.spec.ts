import type { TestFailure } from '@rattlebell/contract/test-command';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { describeTestFailure } from './test-answers.ts';

const failure: TestFailure = {
  crateName: packageNameSchema.parse('acme__geometry'),
  place: { path: 'src/lib.rt', line: 2, column: 5 },
  message: 'assertion failed\nleft: 9\nright: 8',
  printedText: 'before the failure',
};

describe('describeTestFailure', () =>
{
  it('names the dependency and its source without linking to the local file of the same name', () =>
  {
    expect(describeTestFailure('acme__app', failure)).toEqual({
      message: '@acme/geometry src/lib.rt:2:5: assertion failed\nleft: 9\nright: 8',
      place: null,
    });
  });

  it('keeps the dependency name even without a source location', () =>
  {
    expect(describeTestFailure('acme__app', { ...failure, place: null })).toEqual({
      message: '@acme/geometry: assertion failed\nleft: 9\nright: 8',
      place: null,
    });
  });

  it('keeps the clickable locations of the package and its internal crates', () =>
  {
    for (const path of ['src/lib.rt', 'crates/codec/src/lib.rt'])
    {
      const place = { path: path, line: 13, column: 2 };
      expect(describeTestFailure('acme__geometry', { ...failure, place: place })).toEqual({
        message: failure.message,
        place: place,
      });
    }
  });

  it('only links a path inside the project', () =>
  {
    const place = { path: '../sibling/src/lib.rt', line: 3, column: 2 };

    expect(describeTestFailure('acme__geometry', { ...failure, place: place }).place).toBeNull();
  });

  it('bounds the message and puts the dependency path on one line', () =>
  {
    const result = describeTestFailure('acme__app', {
      ...failure,
      place: { path: 'two\nlines.rt', line: 1, column: 2 },
      message: '\u202Efailed ' + 'x'.repeat(5000) + 'end',
    });

    expect(result.message).toMatch(/^@acme\/geometry two lines.rt:1:2: failed x+$/u);
    expect(result.place).toBeNull();
  });
});
