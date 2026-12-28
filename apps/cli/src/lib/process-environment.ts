import type { PlatformPath } from 'node:path';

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

// An empty entry and a relative one never count, since they lead to a folder only from some current folders, such as
// into a project somebody cloned.
export const listAbsolutePathFolders = (pathVariable: string, pathRules: PlatformPath): string[] =>
{
  return pathVariable.split(pathRules.delimiter).filter((entry) => pathRules.isAbsolute(entry));
};
