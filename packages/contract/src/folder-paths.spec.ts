import { describe, expect, it } from 'vitest';

import { isFolderWithin } from './folder-paths.ts';

describe('isFolderWithin', () =>
{
  it.each([
    { name: 'the folder itself', folderPath: '/repo/a', outerPath: '/repo/a', expected: true },
    { name: 'a folder deep in it', folderPath: '/repo/a/b/c', outerPath: '/repo/a', expected: true },
    { name: 'a sibling whose name starts the same', folderPath: '/repo/ab', outerPath: '/repo/a', expected: false },
    { name: 'the folder above', folderPath: '/repo', outerPath: '/repo/a', expected: false },
    { name: 'a folder in the root', folderPath: '/repo', outerPath: '/', expected: true },
  ])('answers $expected for $name', ({ folderPath, outerPath, expected }) =>
  {
    expect(isFolderWithin({ folderPath: folderPath, outerPath: outerPath, separator: '/' })).toBe(expected);
  });

  it.each([
    { name: 'a folder in the root of a drive', folderPath: 'c:\\repo', outerPath: 'c:\\', expected: true },
    { name: 'the root of a drive itself', folderPath: 'c:\\', outerPath: 'c:\\', expected: true },
    { name: 'a folder of another drive', folderPath: 'd:\\repo', outerPath: 'c:\\', expected: false },
  ])('answers $expected for $name on Windows', ({ folderPath, outerPath, expected }) =>
  {
    expect(isFolderWithin({ folderPath: folderPath, outerPath: outerPath, separator: '\\' })).toBe(expected);
  });
});
