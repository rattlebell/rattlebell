import { isCiEnvironment } from './ci-environment.ts';

// The option --frozen-lockfile or --no-frozen-lockfile decides; left out, CI decides.
export const isLockfileFrozen = (option: boolean | null, env: Record<string, string>): boolean =>
{
  if (option !== null)
  {
    return option;
  }

  return isCiEnvironment(env);
};
