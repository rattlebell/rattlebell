import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';
import { findOwnEntry } from '@rattlebell/contract/names';

import type { PackageArgument } from '../../lib/package-arguments.ts';
import type { ProjectFiles } from '../../lib/project-files.ts';

import { findRegistryVersion } from '../../lib/locked-packages.ts';
import { parsePackageArgument } from '../../lib/package-arguments.ts';

export type DocsArguments = {
  // null for a call that names none.
  package: PackageArgument | null;
  // Of a function, a type, or a module, as the person typed it; null for the whole document.
  path: string | null;
};

type DocsSubjectInstalled = {
  kind: 'installed';
  // Of a crate the project has installed; null for the project itself.
  name: PackageName | null;
};

type DocsSubjectPublished = {
  kind: 'published';
  name: PackageName;
  // null for the newest one.
  version: Version | null;
};

export type DocsSubject = DocsSubjectInstalled | DocsSubjectPublished;

export const parseDocsArguments = (positionals: string[]): BellResult<DocsArguments> =>
{
  const { usage } = commandCatalogue.docs;
  const [first, path, ...rest] = positionals;

  if (rest.length > 0)
  {
    return {
      success: false,
      error: {
        code: 'invalid-request',
        message: `The command takes at most a package and a path, and got ${positionals.length} arguments: ${
          positionals.join(' ')
        }; the usage is \`${usage}\`.`,
        fix: `Run \`${usage}\` with one package and one path at most, such as \`bell docs @acme/http codec::decode\`.`,
      },
    };
  }

  if (first === undefined)
  {
    return { success: true, value: { package: null, path: null } };
  }

  // No name of a package holds the separator of a path.
  if (path === undefined && first.includes('::'))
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
    return { kind: 'installed', name: null };
  }

  if (argument.version !== null)
  {
    return { kind: 'published', name: argument.name, version: argument.version };
  }

  if (files?.project.manifest.name === argument.name)
  {
    return { kind: 'installed', name: null };
  }

  const declared = findOwnEntry(files?.project.manifest.dependencies ?? {}, argument.name);
  const locked = findOwnEntry(files?.lockfile?.packages ?? {}, argument.name);
  // Also before an install locks it, since a package of a stranger can bear the name of a folder.
  const isDeclaredByPath = declared !== null && typeof declared !== 'string';

  return isDeclaredByPath || locked?.source === 'path'
    ? { kind: 'installed', name: argument.name }
    : { kind: 'published', name: argument.name, version: findRegistryVersion(locked) };
};
