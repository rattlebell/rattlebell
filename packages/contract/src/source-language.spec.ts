import { describe, expect, it } from 'vitest';

import { findSourceLanguage, sourceExtensionChoices } from './source-language.ts';

describe('findSourceLanguage', () =>
{
  it.each([
    ['src/lib.rt', 'rattle'],
    ['src/lib.rs', 'rattle'],
    ['proofs/Lib.antt', 'antt'],
    ['/work/app/src/two.parts.rt', 'rattle'],
  ])('names the language of %s', (path, language) =>
  {
    expect(findSourceLanguage(path)).toBe(language);
  });

  it.each(['README.md', 'src/greeting.txt', 'src/lib.rt.orig', 'rt', 'src/lib.RT', ''])(
    'names none for %j',
    (path) =>
    {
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
