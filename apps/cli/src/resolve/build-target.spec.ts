import { describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { formatTargetOption, parseTargetOption } from './build-target.ts';

describe('parseTargetOption', () =>
{
  it.each([
    { title: 'the target of every proof without the option', text: null, target: 'x86_64-linux' },
    { title: 'the same target by its name', text: 'x86_64-linux', target: 'x86_64-linux' },
    { title: 'the one of a Mac', text: 'aarch64-darwin', target: 'aarch64-darwin' },
  ])('answers $title', (testCase) =>
  {
    expect(parseTargetOption(testCase.text)).toEqual({ success: true, value: testCase.target });
  });

  it.each(['arm64-macos', 'AARCH64-DARWIN', ''])('refuses "%s" and names the targets bell knows', (text) =>
  {
    expect(getSpecError(parseTargetOption(text))).toEqual({
      code: 'invalid-request',
      message: `There is no target "${text}". bell knows x86_64-linux and aarch64-darwin.`,
      fix: 'Name one of them, or leave out --target, which stands for x86_64-linux.',
    });
  });
});

describe('formatTargetOption', () =>
{
  it('writes the option where a command needs it alone', () =>
  {
    expect(`bell build${formatTargetOption('x86_64-linux')}`).toBe('bell build');
    expect(`bell build${formatTargetOption('aarch64-darwin')}`).toBe('bell build --target aarch64-darwin');
  });
});
