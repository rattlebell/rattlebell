import type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';

import { describe, expect, it } from 'vitest';

import { judgeSpecEntry, SPEC_HTTP } from './judged-entries.fixtures.ts';
import { formatEntryMark } from './mark-text.ts';

const listMarkTexts = (range: string, versions: SpecAnsweredVersion[]): string[] =>
{
  const judgment = judgeSpecEntry({ range: range, versions: versions });

  return judgment.kind === 'judged' ? judgment.marks.map((mark) => formatEntryMark(SPEC_HTTP, mark)) : [];
};

describe('formatEntryMark', () =>
{
  it.each<{ range: string; versions: SpecAnsweredVersion[]; texts: string[]; }>([
    {
      range: '^9.0.0',
      versions: [{ version: '1.0.0' }],
      texts: ['No published version of @acme/http satisfies the range.'],
    },
    {
      range: '*',
      versions: [{ version: '1.0.0', yankedFor: 'Broken\nbadly.' }],
      texts: ['Every published version of @acme/http in the range is yanked: 1.0.0 ("Broken badly.").'],
    },
    {
      range: '*',
      versions: [{ version: '1.0.0', platform: 'refused' }],
      texts: [
        'Every published version of @acme/http in the range is held back: 1.0.0 (the platform refused its proof).',
      ],
    },
    {
      range: '^1.0.0',
      versions: [{ version: '1.0.0', deprecatedFor: 'No longer\n\u202Emaintained.' }, { version: '2.0.0' }],
      texts: [
        'Deprecated: @acme/http 1.0.0, succeeded by @acme/fetch: No longer maintained.',
        '@acme/http 2.0.0 is newer than what the range takes.',
      ],
    },
  ])('says $texts', ({ range, versions, texts }) =>
  {
    expect(listMarkTexts(range, versions)).toEqual(texts);
  });
});
