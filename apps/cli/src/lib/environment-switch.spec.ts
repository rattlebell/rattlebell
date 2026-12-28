import { describe, expect, it } from 'vitest';

import { isEnvironmentFlagSet, isEnvironmentSwitchOff } from './environment-switch.ts';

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

describe('isEnvironmentFlagSet', () =>
{
  it.each([
    { env: {}, set: false },
    { env: { RATTLEBELL_FLAG: '' }, set: false },
    { env: { RATTLEBELL_FLAG: '0' }, set: false },
    { env: { RATTLEBELL_FLAG: 'false' }, set: false },
    { env: { RATTLEBELL_FLAG: 'False' }, set: false },
    { env: { RATTLEBELL_FLAG: 'FALSE' }, set: false },
    { env: { RATTLEBELL_FLAG: '1' }, set: true },
    { env: { RATTLEBELL_FLAG: 'true' }, set: true },
    { env: { RATTLEBELL_FLAG: 'TRUE' }, set: true },
    { env: { RATTLEBELL_FLAG: 'yes' }, set: true },
    { env: { RATTLEBELL_FLAG: 'off' }, set: true },
  ])('answers $set for $env', (testCase) =>
  {
    expect(isEnvironmentFlagSet(testCase.env, 'RATTLEBELL_FLAG')).toBe(testCase.set);
  });
});
