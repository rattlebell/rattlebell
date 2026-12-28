import type { WorkflowAnnotation } from './workflow-annotation.ts';

import { describe, expect, it } from 'vitest';

import { formatWorkflowAnnotation } from './workflow-annotation.ts';

describe('formatWorkflowAnnotation', () =>
{
  it.each<{ level: WorkflowAnnotation['level']; line: string; }>([
    { level: 'warning', line: '::warning::It is closed.' },
    { level: 'error', line: '::error::It is closed.' },
  ])('formats a message of the level $level as "$line"', (testCase) =>
  {
    expect(formatWorkflowAnnotation({ level: testCase.level, message: 'It is closed.' })).toBe(testCase.line);
  });

  it('keeps a message on one line, so it starts no workflow command of its own', () =>
  {
    expect(formatWorkflowAnnotation({ level: 'error', message: '100%0A\r\n::add-mask::text' }))
      .toBe('::error::100%250A%0D%0A::add-mask::text');
  });

  it('names the place and the title', () =>
  {
    const annotation: WorkflowAnnotation = {
      level: 'warning',
      message: 'It is closed.',
      title: 'closed',
      place: { filePath: '/work/src/lib.rt', line: 3, column: 7 },
    };

    expect(formatWorkflowAnnotation(annotation))
      .toBe('::warning file=/work/src/lib.rt,line=3,col=7,title=closed::It is closed.');
  });

  it('keeps a path and a title within their property, whatever characters they hold', () =>
  {
    const annotation: WorkflowAnnotation = {
      level: 'error',
      message: 'It is closed.',
      title: 'a::b\n::error::c',
      place: { filePath: '/50%,line=9/x:y.rt', line: 1, column: 1 },
    };

    expect(formatWorkflowAnnotation(annotation)).toBe(
      '::error file=/50%25%2Cline=9/x%3Ay.rt,line=1,col=1,title=a%3A%3Ab%0A%3A%3Aerror%3A%3Ac::It is closed.',
    );
  });
});
