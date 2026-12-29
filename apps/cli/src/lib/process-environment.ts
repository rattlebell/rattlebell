import type { PlatformPath } from 'node:path';

import { win32 } from 'node:path';

const PATH_VARIABLE = 'PATH';

// The names of the variables of Windows ignore case, and its own name of the PATH is Path.
export const renameWindowsPathVariable = (env: Record<string, string>): Record<string, string> =>
{
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name.toUpperCase() === PATH_VARIABLE ? PATH_VARIABLE : name, value]),
  );
};

export const readProcessEnvironment = (): Record<string, string> =>
{
  const entries = Object.entries(process.env).flatMap(([name, value]) =>
  {
    return value === undefined ? [] : [[name, value] as const];
  });
  const env = Object.fromEntries(entries);

  return process.platform === 'win32' ? renameWindowsPathVariable(env) : env;
};

// Windows takes a `;` between double quotes as a part of the entry, and the quotes, which may stand around a part of it
// alone, never as one. A quote without its end reaches to the end of the variable.
const splitWindowsPathVariable = (pathVariable: string): string[] =>
{
  const entries = pathVariable.match(/(?:[^;"]|"[^"]*(?:"|$))+/g) ?? [];

  return entries.map((entry) => entry.replaceAll('"', ''));
};

// An empty entry and a relative one never count, since they lead to a folder only from some current folders, such as
// into a project somebody cloned.
export const listAbsolutePathFolders = (pathVariable: string, pathRules: PlatformPath): string[] =>
{
  const entries = pathRules.delimiter === win32.delimiter
    ? splitWindowsPathVariable(pathVariable)
    : pathVariable.split(pathRules.delimiter);

  return entries.filter((entry) => pathRules.isAbsolute(entry));
};
