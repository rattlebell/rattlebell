import { describe, expect, it, vi } from 'vitest';

import type { PackageName } from '@rattlebell/contract/names';

import { packageNameSchema } from '@rattlebell/contract/names';

import { memoizeLoad } from './memoize-load.ts';

const arrayName = packageNameSchema.parse('array');
const mapName = packageNameSchema.parse('map');

describe('memoizeLoad', () =>
{
  it('loads each name once, also for a call that comes while the first still loads', async () =>
  {
    const load = vi.fn((name: PackageName) => Promise.resolve(`versions of ${name}`));
    const loadOnce = memoizeLoad(load);

    expect(await Promise.all([loadOnce(arrayName), loadOnce(arrayName), loadOnce(mapName)]))
      .toEqual(['versions of array', 'versions of array', 'versions of map']);
    expect(load.mock.calls).toEqual([['array'], ['map']]);
  });

  it('answers a later call with the failure of the first', async () =>
  {
    const load = vi.fn((): Promise<string> => Promise.reject(new Error('The rows cannot be read.')));
    const loadOnce = memoizeLoad(load);

    await expect(loadOnce(arrayName)).rejects.toThrow('The rows cannot be read.');
    await expect(loadOnce(arrayName)).rejects.toThrow('The rows cannot be read.');
    expect(load).toHaveBeenCalledTimes(1);
  });
});
