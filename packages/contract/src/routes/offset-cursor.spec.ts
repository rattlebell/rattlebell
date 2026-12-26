import { describe, expect, it } from 'vitest';

import { buildOffsetCursorSchema, formatOffsetCursor } from './offset-cursor.ts';

describe('the cursor of an offset', () =>
{
  const cursorSchema = buildOffsetCursorSchema(200);

  it.each([1, 20, 200])('gives back the offset %i it was made of', (offset) =>
  {
    expect(cursorSchema.parse(formatOffsetCursor(offset))).toBe(offset);
  });

  it.each(['0', '201', '020', '-20', '2.5', '2e1', ' 20', '', 'twenty', '9'.repeat(400)])('refuses %j', (text) =>
  {
    expect(cursorSchema.safeParse(text).success).toBe(false);
  });
});
