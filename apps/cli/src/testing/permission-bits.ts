import { stat } from 'node:fs/promises';

export const loadPermissionBits = async (path: string): Promise<number> =>
{
  return (await stat(path)).mode & 0o777;
};
