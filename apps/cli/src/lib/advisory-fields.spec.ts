import { describe, expect, it } from 'vitest';

import type { AdvisoryFieldTexts } from './advisory-fields.ts';

import { noAdvisoryFieldTexts } from '../testing/advisory-field-texts.ts';
import { getSpecError } from '../testing/bell-result.ts';
import { formatAdvisoryFieldWords, parseAdvisoryFields, parseSeverityOption } from './advisory-fields.ts';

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
    expect(parseAdvisoryFields(noAdvisoryFieldTexts)).toStrictEqual({ success: true, value: {} });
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
    expect(parseAdvisoryFields({ ...noAdvisoryFieldTexts, details: text, aliases: text, references: text }))
      .toStrictEqual({
        success: true,
        value: { details: null, aliases: [], references: [] },
      });
  });

  it('leaves the severity to the schema of the route', () =>
  {
    expect(parseAdvisoryFields({ ...noAdvisoryFieldTexts, severity: 'High' })).toStrictEqual({
      success: true,
      value: { severity: 'High' },
    });
  });

  it('refuses an empty range', () =>
  {
    expect(parseAdvisoryFields({ ...noAdvisoryFieldTexts, affected: '' })).toMatchObject({
      success: false,
      error: { code: 'invalid-request', message: 'The option --affected holds an empty range.' },
    });
  });
});

describe('parseSeverityOption', () =>
{
  it('takes a severity of the list', () =>
  {
    expect(parseSeverityOption('high')).toEqual({ success: true, value: 'high' });
  });

  it.each(['High', 'severe', ''])('refuses "%s", and names the severities', (text) =>
  {
    const error = getSpecError(parseSeverityOption(text));

    expect(error.code).toBe('invalid-request');
    expect(error.message).toContain('--severity');
    expect(`${error.message} ${error.fix}`).toContain('low, medium, high, or critical');
  });
});

describe('formatAdvisoryFieldWords', () =>
{
  it('repeats each option that was given, with a placeholder for a free text', () =>
  {
    expect(formatAdvisoryFieldWords(everyText).join(' ')).toBe(
      `--summary <text> --affected '>=1.0.0 <1.4.2' --severity high --details <text> --aliases 'CVE-2026-12345 GHSA-1' --references 'https://a.test/1 https://a.test/2'`,
    );
    expect(formatAdvisoryFieldWords(noAdvisoryFieldTexts)).toEqual([]);
  });

  it('keeps an empty value, which clears a field', () =>
  {
    expect(formatAdvisoryFieldWords({ ...noAdvisoryFieldTexts, details: '', aliases: ' ' }).join(' ')).toBe(
      `--details '' --aliases ''`,
    );
  });
});
