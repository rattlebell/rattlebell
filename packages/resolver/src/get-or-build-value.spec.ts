import { describe, expect, it, vi } from 'vitest';

import { getOrBuildValue } from './get-or-build-value.ts';

describe('getOrBuildValue', () =>
{
  it('builds the value of a key once and keeps it in the map', () =>
  {
    const values = new Map<string, string[]>();
    const buildValue = vi.fn((): string[] => []);
    const built = getOrBuildValue(values, 'array', buildValue);

    expect(getOrBuildValue(values, 'array', buildValue)).toBe(built);
    expect(values.get('array')).toBe(built);
    expect(buildValue).toHaveBeenCalledTimes(1);
  });

  it('takes a value that stands in the map, also a falsy one', () =>
  {
    const buildValue = vi.fn(() => 1);

    expect(getOrBuildValue(new Map([['array', 0]]), 'array', buildValue)).toBe(0);
    expect(buildValue).not.toHaveBeenCalled();
  });
});
