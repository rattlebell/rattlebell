import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildVersionReadingSchema } from './version-reading.ts';

describe('buildVersionReadingSchema', () =>
{
  const schema = buildVersionReadingSchema({ lineCount: z.number() });

  it.each([{ state: 'available', lineCount: 3 }, { state: 'pending' }, { state: 'none' }])('reads %j', (reading) =>
  {
    expect(schema.parse(reading)).toEqual(reading);
  });

  it.each([{ state: 'refused' }, { state: 'available' }, { lineCount: 3 }])(
    'refuses %j, which has an unknown state, no fields, or no state',
    (answer) =>
    {
      expect(schema.safeParse(answer).success).toBe(false);
    },
  );
});
