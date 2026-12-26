import { describe, expect, it } from 'vitest';

import { packageNameSchema } from '@rattlebell/contract/names';

import { buildCrateLinkFolderPath } from './crate-links.ts';

describe('buildCrateLinkFolderPath', () =>
{
  it('names the link of a crate in the folder of the project by its crate name', () =>
  {
    const crateName = packageNameSchema.parse('acme__geometry');

    expect(buildCrateLinkFolderPath('/work/app', crateName)).toBe('/work/app/.rattlebell/crates/acme__geometry');
  });
});
