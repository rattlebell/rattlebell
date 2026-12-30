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
      'crates/codec leaves @acme/http and is a package of its own from now on. For @acme/http to use it, add "codec": { "path": "crates/codec" } to the dependencies in its rattlebell.json, and name it codec in its sources, in place of acme__http___codec. A publish of @acme/http also needs a "version" beside that path, a range that takes the version of codec.',
    );
  });

  it('asks for another name, and names no dependency, where both packages bear one name', () =>
  {
    const packageName = packageNameSchema.parse('codec');

    expect(formatLeftPackageNotice({
      outerPackageName: packageName,
      folderPath: 'crates/codec',
      packageName: packageName,
    })).toBe(
      'crates/codec leaves codec and is a package of its own from now on. Both packages bear the name codec, and no package can depend on one of its own name. For the outer one to use it, first give the new package another name in crates/codec/rattlebell.json.',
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
