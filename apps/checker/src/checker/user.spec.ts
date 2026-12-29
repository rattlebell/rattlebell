import { describe, expect, it } from 'vitest';

import { endCheckerUserProcesses } from './user.ts';

describe('endCheckerUserProcesses', () =>
{
  it('refuses to signal the processes of root', () =>
  {
    const root = { name: 'checker', uid: 0, gid: 0, home: '/root', startProgramPath: '/no-start-program' };

    expect(() =>
      endCheckerUserProcesses(root, () =>
      {
        // Nothing starts, so no line comes.
      })
    ).toThrow('is root');
  });
});
