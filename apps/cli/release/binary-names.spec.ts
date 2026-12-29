import { describe, expect, it } from 'vitest';

import { buildBinaryArchiveName, buildExecutableName, listOtherPrograms } from './binary-names.ts';

describe('buildBinaryArchiveName', () =>
{
  it.each<{ platform: NodeJS.Platform; architecture: string; archiveName: string; }>([
    { platform: 'linux', architecture: 'x64', archiveName: 'bell-linux-x64.tar.gz' },
    { platform: 'linux', architecture: 'arm64', archiveName: 'bell-linux-arm64.tar.gz' },
    { platform: 'darwin', architecture: 'arm64', archiveName: 'bell-macos-arm64.tar.gz' },
    { platform: 'darwin', architecture: 'x64', archiveName: 'bell-macos-x64.tar.gz' },
    { platform: 'win32', architecture: 'x64', archiveName: 'bell-windows-x64.zip' },
  ])('names the archive of $platform on $architecture $archiveName', (testCase) =>
  {
    expect(buildBinaryArchiveName(testCase.platform, testCase.architecture)).toBe(testCase.archiveName);
  });
});

describe('buildExecutableName', () =>
{
  it('ends in .exe on Windows alone', () =>
  {
    expect(buildExecutableName('win32')).toBe('bell.exe');
    expect(buildExecutableName('linux')).toBe('bell');
  });
});

describe('listOtherPrograms', () =>
{
  it('starts the other names through .cmd files on Windows, and through links elsewhere', () =>
  {
    expect(listOtherPrograms('win32')).toEqual([
      { name: 'b', fileName: 'b.cmd' },
      { name: 'rattlebell', fileName: 'rattlebell.cmd' },
    ]);
    expect(listOtherPrograms('darwin')).toEqual([
      { name: 'b', fileName: 'b' },
      { name: 'rattlebell', fileName: 'rattlebell' },
    ]);
  });
});
