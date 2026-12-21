import { describe, expect, it } from 'vitest';

import { parsePlatformCheckCallerId } from './aws-platform-check-storage.ts';

describe('parsePlatformCheckCallerId', () =>
{
  it('parses the UserId of the role session of a task', () =>
  {
    expect(parsePlatformCheckCallerId('AROAEXAMPLEROLEID:4f1c2b7e9a0d4e5f8a6b3c2d1e0f9a8b')).toBe(
      'AROAEXAMPLEROLEID:4f1c2b7e9a0d4e5f8a6b3c2d1e0f9a8b',
    );
  });

  it.each([
    { title: 'a missing UserId', userId: undefined },
    { title: 'an empty UserId', userId: '' },
    { title: 'a UserId with a slash', userId: 'AROAEXAMPLEROLEID:task/1' },
    { title: 'a UserId with a space', userId: 'AROAEXAMPLEROLEID: task' },
  ])('answers null for $title', (testCase) =>
  {
    expect(parsePlatformCheckCallerId(testCase.userId)).toBeNull();
  });
});
