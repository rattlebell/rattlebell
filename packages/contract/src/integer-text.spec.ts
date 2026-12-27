import { describe, expect, it } from 'vitest';

import { buildPositiveIntegerTextSchema } from './integer-text.ts';

describe('buildPositiveIntegerTextSchema', () =>
{
  const integerSchema = buildPositiveIntegerTextSchema(200);

  it.each([
    { text: '1', value: 1 },
    { text: '20', value: 20 },
    { text: '200', value: 200 },
  ])('reads $text', (testCase) =>
  {
    expect(integerSchema.parse(testCase.text)).toBe(testCase.value);
  });

  it.each(['0', '201', '020', '-20', '2.5', '2e1', ' 20', '', 'twenty', '9'.repeat(400)])('refuses %j', (text) =>
  {
    expect(integerSchema.safeParse(text).success).toBe(false);
  });
});
