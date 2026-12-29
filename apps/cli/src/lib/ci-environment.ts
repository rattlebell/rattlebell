import { isEnvironmentFlagSet } from './environment-switch.ts';

export const isCiEnvironment = (env: Record<string, string>): boolean =>
{
  return isEnvironmentFlagSet(env, 'CI');
};
