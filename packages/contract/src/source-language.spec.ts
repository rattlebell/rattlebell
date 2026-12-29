import { describe, expect, it } from 'vitest';

import { findSourceExtension, findSourceLanguage, sourceExtensionChoices } from './source-language.ts';

describe('findSourceExtension and findSourceLanguage', () =>
{
  it.each([
    ['src/lib.rt', '.rt', 'rattle'],
    ['src/lib.rs', '.rs', 'rattle'],
    ['proofs/Lib.antt', '.antt', 'antt'],
    ['/work/app/src/two.parts.rt', '.rt', 'rattle'],
  ])('name the extension and the language of %s', (path, extension, language) =>
  {
    expect(findSourceExtension(path)).toBe(extension);
    expect(findSourceLanguage(path)).toBe(language);
  });

  it.each(['README.md', 'src/greeting.txt', 'src/lib.rt.orig', 'rt', 'src/lib.RT', ''])(
    'name none for %j',
    (path) =>
    {
      expect(findSourceExtension(path)).toBeNull();
      expect(findSourceLanguage(path)).toBeNull();
    },
  );
});

describe('sourceExtensionChoices', () =>
{
  it('lists every extension', () =>
  {
    expect(sourceExtensionChoices).toBe('.rt, .rs, or .antt');
  });
});
