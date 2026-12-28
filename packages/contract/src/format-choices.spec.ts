import { describe, expect, it } from 'vitest';

import { formatChoices } from './format-choices.ts';

describe('formatChoices', () =>
{
  it.each([
    { choices: ['bash'], text: 'bash' },
    { choices: ['bash', 'zsh'], text: 'bash or zsh' },
    { choices: ['bash', 'zsh', 'fish'], text: 'bash, zsh, or fish' },
  ])('lists $choices as "$text"', (testCase) =>
  {
    expect(formatChoices(testCase.choices)).toBe(testCase.text);
  });
});
