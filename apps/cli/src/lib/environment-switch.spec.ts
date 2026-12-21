import { describe, expect, it } from 'vitest';

import { isEnvironmentSwitchOff } from './environment-switch.ts';

describe('isEnvironmentSwitchOff', () =>
{
  it.each([
    { value: 'off', off: true },
    { value: 'OFF', off: true },
    { value: 'on', off: false },
    { value: '0', off: false },
  ])('answers $off for $value', (testCase) =>
  {
    expect(isEnvironmentSwitchOff({ RATTLEBELL_SWITCH: testCase.value }, 'RATTLEBELL_SWITCH')).toBe(testCase.off);
  });

  it('answers false for an unset variable', () =>
  {
    expect(isEnvironmentSwitchOff({}, 'RATTLEBELL_SWITCH')).toBe(false);
  });
});
