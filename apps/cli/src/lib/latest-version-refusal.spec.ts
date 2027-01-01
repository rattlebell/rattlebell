import { describe, expect, it } from 'vitest';

import { buildLatestVersionRefusal } from './latest-version-refusal.ts';

describe('buildLatestVersionRefusal', () =>
{
  it('says in the role of a broken thing that the platform refused the proof', () =>
  {
    expect(buildLatestVersionRefusal('refused')).toEqual({
      role: 'broken',
      text: '(the platform refused its proof)',
    });
  });

  it.each(['accepted', 'not-checked', null] as const)('tells nothing of the check state %s', (checkState) =>
  {
    expect(buildLatestVersionRefusal(checkState)).toBeNull();
  });
});
