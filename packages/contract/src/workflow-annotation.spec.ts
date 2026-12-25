import { describe, expect, it } from 'vitest';

import { formatWorkflowAnnotation } from './workflow-annotation.ts';

describe('formatWorkflowAnnotation', () =>
{
  it.each<{ level: 'warning' | 'error'; line: string; }>([
    { level: 'warning', line: '::warning::It is closed.' },
    { level: 'error', line: '::error::It is closed.' },
  ])('formats a message of the level $level as "$line"', (testCase) =>
  {
    expect(formatWorkflowAnnotation(testCase.level, 'It is closed.')).toBe(testCase.line);
  });

  it('keeps a message on one line, so it starts no workflow command of its own', () =>
  {
    expect(formatWorkflowAnnotation('error', '100%0A\r\n::add-mask::text'))
      .toBe('::error::100%250A%0D%0A::add-mask::text');
  });
});
