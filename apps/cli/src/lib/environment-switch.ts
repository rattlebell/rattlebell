// The value of a switch of bell, such as RATTLEBELL_ANIMATION, that turns its feature off, in any case of its letters.
const SWITCH_OFF_VALUE = 'off';

export const isEnvironmentSwitchOff = (env: Record<string, string>, variableName: string): boolean =>
{
  return env[variableName]?.toLowerCase() === SWITCH_OFF_VALUE;
};
