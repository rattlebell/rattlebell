import { describe, expect, it } from 'vitest';

import type { CheckerUser } from './user.ts';

import { ownUid } from '../proved-program.fixtures.ts';
import { endCheckerUserProcesses } from './user.ts';

describe('endCheckerUserProcesses', () =>
{
  it('refuses to end the processes of its own user', () =>
  {
    const ownUser: CheckerUser = {
      name: 'checker',
      uid: ownUid,
      gid: 0,
      home: '/no-home',
      startCommand: ['/no-start-program'],
    };

    expect(() =>
      endCheckerUserProcesses(ownUser, () =>
      {
        // Nothing starts, so no line comes.
      })
    ).toThrow('is the user of the runner');
  });
});
