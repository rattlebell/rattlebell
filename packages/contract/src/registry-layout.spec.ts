import { describe, expect, it } from 'vitest';

import { packageNameSchema } from './names.ts';
import {
  buildTarballPath,
  buildToolchainArchiveKey,
  buildToolchainArchivePath,
  parseTarballPath,
} from './registry-layout.ts';
import { rattleRevisionSchema } from './toolchains.ts';
import { versionSchema } from './versions.ts';

const RATTLE_REVISION = rattleRevisionSchema.parse('0123456789abcdef0123456789abcdef01234567');

describe('parseTarballPath', () =>
{
  it.each([
    { case: 'a flat name', name: 'file_path', version: '1.2.3' },
    { case: 'a scoped name', name: 'acme__file_path', version: '0.1.0' },
    { case: 'a version with a prerelease', name: 'file_path', version: '2.0.0-rc.1' },
  ])('takes back the name and the version of $case', (testCase) =>
  {
    const name = packageNameSchema.parse(testCase.name);
    const version = versionSchema.parse(testCase.version);

    expect(parseTarballPath(buildTarballPath(name, version))).toEqual({ name: name, version: version });
  });

  it.each([
    '/registry/tarballs/file_path/1.2.3.tar.gz',
    '/registry/tarballs/file_path/1.2.3',
    '/registry/tarballs/file_path/extra/1.2.3.tgz',
    '/registry/tarballs/1.2.3.tgz',
    '/registry/tarballs/',
    '/registry/other/file_path/1.2.3.tgz',
    '/api/v1/packages/file_path/index',
    'registry/tarballs/file_path/1.2.3.tgz',
    '/registry/tarballs/File_Path/1.2.3.tgz',
    '/registry/tarballs/@acme/file_path/1.2.3.tgz',
    '/registry/tarballs/file_path/v1.2.3.tgz',
    '/registry/tarballs/file_path/1.2.3+build.5.tgz',
    '/registry/tarballs/file_path/.tgz',
    '',
  ])('answers null for %j, which is no tarball', (path) =>
  {
    expect(parseTarballPath(path)).toBeNull();
  });
});

describe('buildToolchainArchiveKey', () =>
{
  it('keys the archive by its target and its commit in the folder toolchains', () =>
  {
    const key = buildToolchainArchiveKey('x86_64-linux', RATTLE_REVISION);

    expect(key).toBe(`toolchains/x86_64-linux/${RATTLE_REVISION}.tgz`);
  });
});

describe('buildToolchainArchivePath', () =>
{
  it('serves the archive below the registry, at a path parseTarballPath takes for no tarball', () =>
  {
    const path = buildToolchainArchivePath('x86_64-linux', RATTLE_REVISION);

    expect(path).toBe(`/registry/toolchains/x86_64-linux/${RATTLE_REVISION}.tgz`);
    expect(parseTarballPath(path)).toBeNull();
  });
});
