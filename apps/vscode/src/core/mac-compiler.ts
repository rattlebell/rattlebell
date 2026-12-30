import { holdsTaskVariable } from './bell-start.ts';

// Tasks and source checks use the same machine setting, including the empty string for the locked compiler.
export const isMacCompilerPath = (path: string | null): path is string =>
{
  return path !== null && (path === '' || (path.startsWith('/') && !path.includes('\0') && !holdsTaskVariable([path])));
};
