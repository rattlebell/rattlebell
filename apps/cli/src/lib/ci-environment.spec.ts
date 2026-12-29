import { describe, expect, it } from 'vitest';

import { isCiEnvironment } from './ci-environment.ts';

describe('isCiEnvironment', () =>
{
  it('names a CI where the environment sets CI alone', () =>
  {
    expect(isCiEnvironment({ CI: 'true' })).toBe(true);
    expect(isCiEnvironment({})).toBe(false);
  });
});
