import { posix, win32 } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { listAbsolutePathFolders, readProcessEnvironment, renameWindowsPathVariable } from './process-environment.ts';

describe('readProcessEnvironment', () =>
{
  afterEach(() =>
  {
    vi.unstubAllEnvs();
  });

  it('answers each variable that is set, also one with an empty value', () =>
  {
    vi.stubEnv('RATTLEBELL_SPEC_SET', 'spec');
    vi.stubEnv('RATTLEBELL_SPEC_EMPTY', '');
    vi.stubEnv('RATTLEBELL_SPEC_UNSET', undefined);

    const env = readProcessEnvironment();

    expect(env).toMatchObject({ RATTLEBELL_SPEC_SET: 'spec', RATTLEBELL_SPEC_EMPTY: '' });
    expect(env).not.toHaveProperty('RATTLEBELL_SPEC_UNSET');
  });

  it('answers the PATH of the system under that name', () =>
  {
    expect(readProcessEnvironment()['PATH']).toBe(process.env['PATH']);
  });
});

describe('renameWindowsPathVariable', () =>
{
  it.each(['Path', 'PATH', 'path'])('answers the variable %s as PATH, and every other one as it is', (name) =>
  {
    expect(renameWindowsPathVariable({ [name]: 'C:\\tools', PathExt: '.EXE' })).toEqual({
      PATH: 'C:\\tools',
      PathExt: '.EXE',
    });
  });
});

describe('listAbsolutePathFolders', () =>
{
  it('answers the folders in their order, without an empty or a relative entry', () =>
  {
    expect(listAbsolutePathFolders('/usr/bin::tools:.:/bin/', posix)).toEqual(['/usr/bin', '/bin/']);
    expect(listAbsolutePathFolders('C:\\Program Files\\Git\\cmd;;tools;.;C:tools;D:\\bin\\', win32)).toEqual([
      'C:\\Program Files\\Git\\cmd',
      'D:\\bin\\',
    ]);
    expect(listAbsolutePathFolders('', posix)).toEqual([]);
  });

  it.each([
    { title: 'a quoted entry', pathVariable: '"C:\\Program Files\\Git"', folders: ['C:\\Program Files\\Git'] },
    { title: 'a quoted semicolon', pathVariable: 'C:\\a;"C:\\b;c";D:\\d', folders: ['C:\\a', 'C:\\b;c', 'D:\\d'] },
    { title: 'quotes around a part', pathVariable: 'C:\\"b;c"\\bin;D:\\d', folders: ['C:\\b;c\\bin', 'D:\\d'] },
    { title: 'a quote without its end', pathVariable: 'C:\\a;"C:\\b;D:\\d', folders: ['C:\\a', 'C:\\b;D:\\d'] },
    { title: 'a quoted relative or empty entry', pathVariable: '"tools";"";"C:tools";D:\\d', folders: ['D:\\d'] },
  ])('reads $title as Windows does', ({ pathVariable, folders }) =>
  {
    expect(listAbsolutePathFolders(pathVariable, win32)).toEqual(folders);
  });

  it('keeps a quote as a character of the name on other systems', () =>
  {
    expect(listAbsolutePathFolders('/a"b:c":"/d"', posix)).toEqual(['/a"b']);
  });
});
