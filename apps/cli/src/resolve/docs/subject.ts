import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { findOwnEntry } from '@rattlebell/contract/names';

import type { PackageArgument } from '../../lib/package-arguments.ts';
import type { ProjectFiles } from '../../lib/project-files.ts';

import { refuseArguments } from '../../command.ts';
import { findRegistryVersion } from '../../lib/locked-packages.ts';
import { parsePackageArgument } from '../../lib/package-arguments.ts';
import { PATH_SEPARATOR } from '../rattle-paths.ts';

export type DocsArguments = {
  // null for a call that names none.
  package: PackageArgument | null;
  // Of a function, a type, or a module, as the person typed it; null for the whole document.
  path: string | null;
};

type DocsSubjectProject = {
  kind: 'project';
};

// A crate below the project, which reads it with the toolchain and the versions it locks.
export type DocsSubjectInstalled = {
  kind: 'installed';
  name: PackageName;
  // The one the registry can serve the document of; null for a path dependency.
  publishedVersion: Version | null;
};

export type DocsSubjectPublished = {
  kind: 'published';
  name: PackageName;
  // null for the newest one.
  version: Version | null;
};

export type DocsSubject = DocsSubjectProject | DocsSubjectInstalled | DocsSubjectPublished;

export const parseDocsArguments = (positionals: string[]): BellResult<DocsArguments> =>
{
  const { usage } = commandCatalogue.docs;
  const [first, path, ...rest] = positionals;

  if (rest.length > 0)
  {
    return refuseArguments(
      'docs',
      `The command takes at most a package and a path, and got ${positionals.length} arguments: ${
        positionals.join(' ')
      }.`,
    );
  }

  if (first === undefined)
  {
    return { success: true, value: { package: null, path: null } };
  }

  // No name of a package holds the separator of a path.
  if (path === undefined && first.includes(PATH_SEPARATOR))
  {
    return { success: true, value: { package: null, path: first } };
  }

  const argument = parsePackageArgument([first], usage);

  return argument.success
    ? { success: true, value: { package: argument.value, path: path ?? null } }
    : argument;
};

// The files are null outside a project.
export const findDocsSubject = (argument: PackageArgument | null, files: ProjectFiles | null): DocsSubject =>
{
  if (argument === null)
  {
    return { kind: 'project' };
  }

  const locked = findOwnEntry(files?.lockfile?.packages ?? {}, argument.name);

  if (argument.version === null)
  {
    if (files?.project.manifest.name === argument.name)
    {
      return { kind: 'project' };
    }

    const declared = findOwnEntry(files?.project.manifest.dependencies ?? {}, argument.name);
    // Also before an install locks it, since a package of a stranger can bear the name of a folder.
    const isDeclaredByPath = declared !== null && typeof declared !== 'string';

    if (isDeclaredByPath || locked?.source === 'path')
    {
      return { kind: 'installed', name: argument.name, publishedVersion: null };
    }
  }

  const lockedVersion = findRegistryVersion(locked);
  const version = argument.version ?? lockedVersion;

  // Without a locked toolchain, the project has none to read the version with.
  return version !== null && version === lockedVersion && files?.lockfile?.toolchain !== undefined
    ? { kind: 'installed', name: argument.name, publishedVersion: version }
    : { kind: 'published', name: argument.name, version: version };
};
