import { describe, expect, it } from 'vitest';

import { formatChoices } from './format-choices.ts';

describe('formatChoices', () =>
{
  it.each([
    { choices: [], text: '' },
    { choices: ['bash'], text: 'bash' },
    { choices: ['bash', 'zsh'], text: 'bash or zsh' },
    { choices: ['bash', 'zsh', 'fish'], text: 'bash, zsh, or fish' },
    { choices: ['a', 'b', 'c', 'd'], text: 'a, b, c, or d' },
    { choices: ['a, b', 'c', 'd or e'], text: 'a, b, c, or d or e' },
  ])('lists $choices as "$text"', (testCase) =>
  {
    expect(formatChoices(testCase.choices)).toBe(testCase.text);
  });
});
