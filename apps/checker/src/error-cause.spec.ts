import { describe, expect, it } from 'vitest';

import { formatErrorCause } from './error-cause.ts';

const buildSystemError = (code: string): Error =>
{
  return Object.assign(new Error(`${code}: open '/home/checker/project'`), { code: code });
};

class AccessDenied extends Error
{
  override name = 'AccessDenied';
}

describe('formatErrorCause', () =>
{
  it.each([
    { title: 'the code of a system error', error: buildSystemError('EACCES'), cause: 'EACCES' },
    { title: 'the name of an error without a code', error: new AccessDenied('Access Denied'), cause: 'AccessDenied' },
    { title: 'unknown for a value that is no error', error: 'failed', cause: 'unknown' },
  ])('answers $title', (testCase) =>
  {
    expect(formatErrorCause(testCase.error)).toBe(testCase.cause);
  });
});
