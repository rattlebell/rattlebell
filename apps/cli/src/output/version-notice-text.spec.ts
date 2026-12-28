import { describe, expect, it } from 'vitest';

import { specDeprecation } from '../testing/package-documents.ts';
import { formatDeprecationLine, formatIsoTime } from './version-notice-text.ts';

describe('formatIsoTime', () =>
{
  it.each(
    [
      { form: 'person', text: '2026-12-01' },
      { form: 'plain', text: '2026-12-01T10:00:00.000Z' },
    ] as const,
  )('answers $text to the form $form', ({ form, text }) =>
  {
    const reader = { form: form, isVerbose: false, platform: 'linux' };

    expect(formatIsoTime('2026-12-01T10:00:00.000Z', reader)).toBe(text);
  });
});

describe('formatDeprecationLine', () =>
{
  it('names the successor by its display name before the message', () =>
  {
    expect(formatDeprecationLine('json 1.2.0', specDeprecation)).toBe(
      'json 1.2.0, succeeded by @acme/fetch: No longer maintained.',
    );
  });

  it('names no successor where there is none, and keeps the message on one line', () =>
  {
    expect(formatDeprecationLine('2026-12-01', { ...specDeprecation, successor: null, message: 'Old.\nGone.' })).toBe(
      '2026-12-01: Old. Gone.',
    );
  });
});
