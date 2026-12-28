// The value of a switch of bell, such as RATTLEBELL_ANIMATION, that turns its feature off, in any case of its letters.
const SWITCH_OFF_VALUE = 'off';

export const isEnvironmentSwitchOff = (env: Record<string, string>, variableName: string): boolean =>
{
  return env[variableName]?.toLowerCase() === SWITCH_OFF_VALUE;
};

const FLAG_UNSET_VALUES = ['', '0', 'false'];

// Whether a variable that turns something on by being set, such as CI, does so; a value that is empty, 0, or false, in
// any case of its letters, counts as not set.
export const isEnvironmentFlagSet = (env: Record<string, string>, variableName: string): boolean =>
{
  const value = env[variableName];

  return value !== undefined && !FLAG_UNSET_VALUES.includes(value.toLowerCase());
};
