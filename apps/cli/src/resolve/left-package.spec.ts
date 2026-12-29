import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { formatLeftPackageNotice } from './left-package.ts';

const formatNotice = (folderPath: string): string | null =>
{
  return formatLeftPackageNotice({
    outerPackageName: packageNameSchema.parse('acme__http'),
    folderPath: folderPath,
    packageName: packageNameSchema.parse('codec'),
  });
};

describe('formatLeftPackageNotice', () =>
{
  it('names the package around the folder, and both names of the crate', () =>
  {
    expect(formatNotice('crates/codec')).toBe(
      'crates/codec leaves @acme/http and is a package of its own from now on. For @acme/http to use it, add "codec": { "path": "crates/codec" } to the dependencies in its rattlebell.json, and name it codec in its sources, in place of acme__http___codec.',
    );
  });

  it.each([
    { title: 'another folder', folderPath: 'tools/codec' },
    { title: 'the folder of the crates itself', folderPath: 'crates' },
    { title: 'a folder inside an internal crate', folderPath: 'crates/codec/src' },
    { title: 'a folder whose name no internal crate has', folderPath: 'crates/acme__codec' },
  ])('says nothing of $title', ({ folderPath }) =>
  {
    expect(formatNotice(folderPath)).toBeNull();
  });
});
