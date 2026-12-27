import { describe, expect, it } from 'vitest';

import { buildOffsetCursorSchema, formatOffsetCursor } from './offset-cursor.ts';

describe('the cursor of an offset', () =>
{
  const cursorSchema = buildOffsetCursorSchema(200);

  it.each([1, 20, 200])('gives back the offset %i it was made of', (offset) =>
  {
    expect(cursorSchema.parse(formatOffsetCursor(offset))).toBe(offset);
  });

  it.each([0, 201])('refuses the offset %i', (offset) =>
  {
    expect(cursorSchema.safeParse(formatOffsetCursor(offset)).success).toBe(false);
  });
});
