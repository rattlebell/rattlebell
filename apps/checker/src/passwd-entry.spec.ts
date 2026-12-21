import { describe, expect, it } from 'vitest';

import { findPasswdEntry } from './passwd-entry.ts';

const PASSWD_TEXT = `root:x:0:0:root:/root:/bin/bash
daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin
checker:x:10001:10001::/home/checker:/bin/sh
`;

describe('findPasswdEntry', () =>
{
  it('finds the ids and the home of the user', () =>
  {
    expect(findPasswdEntry(PASSWD_TEXT, 'checker')).toEqual({ uid: 10001, gid: 10001, home: '/home/checker' });
    expect(findPasswdEntry(PASSWD_TEXT, 'root')).toEqual({ uid: 0, gid: 0, home: '/root' });
  });

  it.each([
    { title: 'a user no line names', passwdText: PASSWD_TEXT, userName: 'builder' },
    { title: 'a user whose name only starts a line', passwdText: PASSWD_TEXT, userName: 'check' },
    { title: 'a line of six fields', passwdText: 'checker:x:10001:10001:/home/checker:/bin/sh', userName: 'checker' },
    { title: 'a uid that is no number', passwdText: 'checker:x:abc:10001::/home/checker:/bin/sh', userName: 'checker' },
    { title: 'a gid that is empty', passwdText: 'checker:x:10001:::/home/checker:/bin/sh', userName: 'checker' },
    { title: 'a relative home', passwdText: 'checker:x:10001:10001::home/checker:/bin/sh', userName: 'checker' },
    { title: 'an empty text', passwdText: '', userName: 'checker' },
  ])('answers null for $title', (testCase) =>
  {
    expect(findPasswdEntry(testCase.passwdText, testCase.userName)).toBeNull();
  });
});
