import { describe, expect, it } from 'vitest';

import type { AdvisoryFieldTexts } from './advisory-fields.ts';

import { formatAdvisoryFieldWords, parseAdvisoryFields } from './advisory-fields.ts';

const noTexts: AdvisoryFieldTexts = {
  summary: null,
  affected: null,
  severity: null,
  details: null,
  aliases: null,
  references: null,
};

const everyText: AdvisoryFieldTexts = {
  summary: 'A crafted path escapes.',
  affected: '>=1.0.0  <1.4.2',
  severity: 'high',
  details: 'First.\n\nSecond.',
  aliases: ' CVE-2026-12345\nGHSA-1 ',
  references: 'https://a.test/1  https://a.test/2',
};

describe('parseAdvisoryFields', () =>
{
  it('gives no key for an option that was left out', () =>
  {
    expect(parseAdvisoryFields(noTexts)).toStrictEqual({ success: true, value: {} });
  });

  it('reads each option, and splits the lists at white space', () =>
  {
    expect(parseAdvisoryFields(everyText)).toStrictEqual({
      success: true,
      value: {
        summary: 'A crafted path escapes.',
        affected: [{ introduced: '1.0.0', fixed: '1.4.2' }],
        severity: 'high',
        details: 'First.\n\nSecond.',
        aliases: ['CVE-2026-12345', 'GHSA-1'],
        references: [{ url: 'https://a.test/1' }, { url: 'https://a.test/2' }],
      },
    });
  });

  it.each(['', ' '])('clears the details, the aliases, and the references by "%s"', (text) =>
  {
    expect(parseAdvisoryFields({ ...noTexts, details: text, aliases: text, references: text })).toStrictEqual({
      success: true,
      value: { details: null, aliases: [], references: [] },
    });
  });

  it.each(['', 'High', 'severe'])('refuses the severity "%s"', (severity) =>
  {
    expect(parseAdvisoryFields({ ...noTexts, severity: severity })).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: 'The option --severity is not low, medium, high, or critical.',
        fix: 'Write one of low, medium, high, or critical after --severity, then run the command again.',
      },
    });
  });

  it('refuses an empty range', () =>
  {
    expect(parseAdvisoryFields({ ...noTexts, affected: '' })).toMatchObject({
      success: false,
      error: { code: 'invalid-request', message: 'The option --affected holds an empty range.' },
    });
  });
});

describe('formatAdvisoryFieldWords', () =>
{
  it('repeats each option that was given, with a placeholder for a free text', () =>
  {
    expect(formatAdvisoryFieldWords(everyText).join(' ')).toBe(
      `--summary <text> --affected '>=1.0.0 <1.4.2' --severity high --details <text> --aliases 'CVE-2026-12345 GHSA-1' --references 'https://a.test/1 https://a.test/2'`,
    );
    expect(formatAdvisoryFieldWords(noTexts)).toEqual([]);
  });

  it('keeps an empty value, which clears a field', () =>
  {
    expect(formatAdvisoryFieldWords({ ...noTexts, details: '', aliases: ' ' }).join(' ')).toBe(
      `--details '' --aliases ''`,
    );
  });
});
