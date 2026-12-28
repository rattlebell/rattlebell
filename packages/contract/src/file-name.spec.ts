import { describe, expect, it } from 'vitest';

import { getFileName } from './file-name.ts';

describe('getFileName', () =>
{
  it.each([
    { path: 'src/lib.rt', fileName: 'lib.rt' },
    { path: 'app/src/main.rs', fileName: 'main.rs' },
    { path: 'Rattle.json', fileName: 'Rattle.json' },
    { path: 'src/', fileName: '' },
  ])('reads the file name of $path as $fileName', (testCase) =>
  {
    expect(getFileName(testCase.path)).toBe(testCase.fileName);
  });
});
