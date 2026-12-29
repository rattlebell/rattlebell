import { resolve } from 'node:path';

import type { BuildOptions } from '../resolve/build-command.ts';

// The options with the folder of --compiler as an absolute path, so a command that names it works from any folder.
export const resolveBuildOptions = (options: BuildOptions, cwd: string): BuildOptions =>
{
  // Keep an empty argument for parseBuildCommand. Resolving it would silently select the current folder.
  return options.compiler === null || options.compiler === ''
    ? options
    : { ...options, compiler: resolve(cwd, options.compiler) };
};
