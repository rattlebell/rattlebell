import type { SourceLint } from '@rattlebell/contract/lint-command';

import { describe, expect, it } from 'vitest';

import { describeLint } from './project-lint.ts';

const place = { path: 'crates/codec/src/lib.rt', line: 12, column: 8 };
const lint: SourceLint = {
  subject: 'code',
  level: 'warning',
  name: 'unused_variables',
  message: 'unused variable',
  suggestion: null,
  place: place,
};

describe('describeLint', () =>
{
  it('distinguishes code warnings, denied code and findings on contracts', () =>
  {
    expect(describeLint(lint)).toEqual({ code: lint.name, isError: false, message: lint.message, place: place });
    expect(describeLint({ ...lint, level: 'error' }).isError).toBe(true);
    expect(describeLint({ ...lint, subject: 'contract' }).isError).toBe(true);
  });

  it('shows the suggestion with the message and keeps the lint name on one line', () =>
  {
    const finding = describeLint({
      ...lint,
      name: 'a\nname',
      message: '\u202Ean unused variable',
      suggestion: 'start it\nwith an underscore',
    });

    expect(finding.code).toBe('a name');
    expect(finding.message).toBe('an unused variable\nSuggestion: start it\nwith an underscore');
  });

  it('keeps bounded information without attaching it to an unrelated file', () =>
  {
    const result = describeLint({ ...lint, place: null, message: 'x'.repeat(5000) + 'beyond the limit' });
    expect(result.place).toBeNull();
    expect(result.message).not.toContain('beyond the limit');
  });

  it.each(['/project/lib.rt', '../other/src/lib.rt', 'src/../other.rt', 'D:/app/lib.rt', 'src\\lib.rt'])(
    'leaves %s for the output channel',
    (path) =>
    {
      expect(describeLint({ ...lint, place: { ...place, path: path } }).place).toBeNull();
    },
  );
});
