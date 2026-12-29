import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import type { PackageArgument } from '../../lib/package-arguments.ts';
import type { ProjectFiles } from '../../lib/project-files.ts';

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
  throw new Error(`Nothing reads ${positionals.length} arguments yet.`);
};

// The files are null outside a project.
export const findDocsSubject = (argument: PackageArgument | null, files: ProjectFiles | null): DocsSubject =>
{
  throw new Error(`Nothing finds ${argument?.name ?? files?.project.folderPath ?? 'a subject'} yet.`);
};
