import { describe, expect, it } from 'vitest';

import { formatIsoTime } from './format-iso-time.ts';

describe('formatIsoTime', () =>
{
  it('names the day alone to a person, and the exact time to everyone else', () =>
  {
    expect(formatIsoTime('2026-12-01T10:00:00.000Z', { form: 'person' })).toBe('2026-12-01');
    expect(formatIsoTime('2026-12-01T10:00:00.000Z', { form: 'plain' })).toBe('2026-12-01T10:00:00.000Z');
  });
});
