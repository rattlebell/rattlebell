import { describe, expect, it } from 'vitest';

import { endCheckerUserProcesses } from './user.ts';

describe('endCheckerUserProcesses', () =>
{
  it('refuses to signal the processes of root', () =>
  {
    expect(() => endCheckerUserProcesses({ name: 'checker', uid: 0, gid: 0, home: '/root' })).toThrow('is root');
  });
});
