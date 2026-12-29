import { describe, expect, it } from 'vitest';

import type { ProjectFiles } from '../../lib/project-files.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import {
  buildSpecAppLockfile,
  buildSpecCrateManifest,
  buildSpecRegistryEntry,
  specAppManifest,
} from '../../testing/project-crates.ts';
import { findDocsSubject, parseDocsArguments } from './subject.ts';

const projectLockfile = buildSpecAppLockfile({
  geometry: buildSpecRegistryEntry([], '1.2.0'),
  shapes: { source: 'path', path: '../shapes', dependencies: [] },
});

const projectFiles: ProjectFiles = {
  project: { folderPath: '/project', manifest: specAppManifest },
  lockfile: projectLockfile,
};

describe('parseDocsArguments', () =>
{
  it.each([
    { positionals: [], expected: { package: null, path: null } },
    { positionals: ['codec::decode'], expected: { package: null, path: 'codec::decode' } },
    { positionals: ['codec'], expected: { package: { name: 'codec', version: null }, path: null } },
    { positionals: ['@acme/http@1.2.0'], expected: { package: { name: 'acme__http', version: '1.2.0' }, path: null } },
    {
      positionals: ['@acme/http', 'decode'],
      expected: { package: { name: 'acme__http', version: null }, path: 'decode' },
    },
    {
      positionals: ['@acme/http', 'codec::decode'],
      expected: { package: { name: 'acme__http', version: null }, path: 'codec::decode' },
    },
  ])('reads $positionals', ({ positionals, expected }) =>
  {
    expect(getSpecValue(parseDocsArguments(positionals))).toEqual(expected);
  });

  it.each([
    { title: 'a third argument', positionals: ['@acme/http', 'decode', 'encode'] },
    { title: 'a range in place of a version', positionals: ['@acme/http@^1.2.0'] },
  ])('refuses $title', ({ positionals }) =>
  {
    expect(getSpecError(parseDocsArguments(positionals)).code).toBe('invalid-request');
  });

  it('reads the first of two arguments as a package, also where it is a path', () =>
  {
    expect(parseDocsArguments(['codec::decode', 'encode']).success).toBe(false);
  });
});

describe('findDocsSubject', () =>
{
  it.each<{
    title: string;
    name: string | null;
    version?: string;
    files: ProjectFiles | null;
    expected: ReturnType<typeof findDocsSubject>;
  }>([
    {
      title: 'the project for a call without a package',
      name: null,
      files: null,
      expected: { kind: 'project' },
    },
    {
      title: 'the project for its own name',
      name: 'app',
      files: projectFiles,
      expected: { kind: 'project' },
    },
    {
      title: 'the published version for the name of the project with a version',
      name: 'app',
      version: '1.0.0',
      files: projectFiles,
      expected: { kind: 'published', name: packageNameSchema.parse('app'), version: versionSchema.parse('1.0.0') },
    },
    {
      title: 'the folder of a path dependency',
      name: 'shapes',
      files: projectFiles,
      expected: { kind: 'installed', name: packageNameSchema.parse('shapes'), publishedVersion: null },
    },
    {
      title: 'the folder of a path dependency no install locked yet, not a package of the registry with its name',
      name: 'shapes',
      files: {
        project: {
          ...projectFiles.project,
          manifest: buildSpecCrateManifest({ name: 'app', dependencies: { shapes: { path: '../shapes' } } }),
        },
        lockfile: null,
      },
      expected: { kind: 'installed', name: packageNameSchema.parse('shapes'), publishedVersion: null },
    },
    {
      title: 'the published version for a path dependency with a version',
      name: 'shapes',
      version: '2.0.0',
      files: projectFiles,
      expected: { kind: 'published', name: packageNameSchema.parse('shapes'), version: versionSchema.parse('2.0.0') },
    },
    {
      title: 'the installed version of a package of the registry',
      name: 'geometry',
      files: projectFiles,
      expected: {
        kind: 'installed',
        name: packageNameSchema.parse('geometry'),
        publishedVersion: versionSchema.parse('1.2.0'),
      },
    },
    {
      title: 'the installed version where the call names it',
      name: 'geometry',
      version: '1.2.0',
      files: projectFiles,
      expected: {
        kind: 'installed',
        name: packageNameSchema.parse('geometry'),
        publishedVersion: versionSchema.parse('1.2.0'),
      },
    },
    {
      title: 'the published version where the call names another one than the lockfile',
      name: 'geometry',
      version: '1.3.0',
      files: projectFiles,
      expected: { kind: 'published', name: packageNameSchema.parse('geometry'), version: versionSchema.parse('1.3.0') },
    },
    {
      title: 'the published version for a locked one in a project without a toolchain to read it with',
      name: 'geometry',
      files: { ...projectFiles, lockfile: { formatVersion: 2, packages: projectLockfile.packages } },
      expected: { kind: 'published', name: packageNameSchema.parse('geometry'), version: versionSchema.parse('1.2.0') },
    },
    {
      title: 'the newest version of a package the project does not lock',
      name: 'numbers',
      files: projectFiles,
      expected: { kind: 'published', name: packageNameSchema.parse('numbers'), version: null },
    },
    {
      title: 'the newest version in a project without a lockfile',
      name: 'geometry',
      files: { ...projectFiles, lockfile: null },
      expected: { kind: 'published', name: packageNameSchema.parse('geometry'), version: null },
    },
    {
      title: 'the newest version outside a project',
      name: 'geometry',
      files: null,
      expected: { kind: 'published', name: packageNameSchema.parse('geometry'), version: null },
    },
  ])('takes $title', ({ name, version, files, expected }) =>
  {
    const argument = name === null
      ? null
      : {
        name: packageNameSchema.parse(name),
        version: version === undefined ? null : versionSchema.parse(version),
      };

    expect(findDocsSubject(argument, files)).toEqual(expected);
  });
});
