import { describe, expect, it } from 'vitest';

import { isCiEnvironment } from './ci-environment.ts';

describe('isCiEnvironment', () =>
{
  it('names no CI where the environment sets no CI', () =>
  {
    expect(isCiEnvironment({})).toBe(false);
  });

  it.each(['', '0', 'false', 'FALSE', 'False'])('names no CI for CI=%j', (value) =>
  {
    expect(isCiEnvironment({ CI: value })).toBe(false);
  });

  it.each(['true', 'TRUE', '1', 'yes', 'off'])('names a CI for CI=%j', (value) =>
  {
    expect(isCiEnvironment({ CI: value })).toBe(true);
  });
});
