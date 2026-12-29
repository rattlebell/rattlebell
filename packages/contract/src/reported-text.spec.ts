import { describe, expect, it } from 'vitest';

import { buildNoVerdictAnswer, cutMessage, cutToMessageEnd, toReportedName, toReportedNames } from './reported-text.ts';

describe('cutMessage', () =>
{
  it('keeps a message within the bound of the contract as it is', () =>
  {
    expect(cutMessage('⟦result ≡ 2⟧')).toBe('⟦result ≡ 2⟧');
  });

  it('cuts a longer one, and never inside a character of two code units', () =>
  {
    expect(cutMessage('a'.repeat(5000))).toHaveLength(4096);
    expect(cutMessage(`${'a'.repeat(4095)}𝓁`)).toBe('a'.repeat(4095));
  });
});

describe('cutToMessageEnd', () =>
{
  it('keeps a text within the bound of a message as it is', () =>
  {
    expect(cutToMessageEnd('⟦result ≡ 2⟧')).toBe('⟦result ≡ 2⟧');
  });

  it('keeps the end of a longer one, and never starts inside a character of two code units', () =>
  {
    expect(cutToMessageEnd(`start${'a'.repeat(4096)}`)).toBe('a'.repeat(4096));
    expect(cutToMessageEnd(`𝓁${'a'.repeat(4095)}`)).toBe('a'.repeat(4095));
  });
});

describe('toReportedName', () =>
{
  it('drops the characters the contract refuses in a name', () =>
  {
    expect(toReportedName(`get${String.fromCodePoint(0x1b)}pid\n`)).toBe('getpid');
  });

  it('says so for a name of which nothing is left', () =>
  {
    expect(toReportedName('\n')).toBe('a name with no printable character');
  });
});

describe('toReportedNames', () =>
{
  it('names each once, in the order given', () =>
  {
    expect(toReportedNames(['b', 'a', 'b'])).toEqual({ names: ['b', 'a'], isComplete: true });
  });

  it('says that names are missing past the bound of the contract', () =>
  {
    const reported = toReportedNames(Array.from({ length: 51 }, (_, i) => `name-${i}`));

    expect(reported.names).toHaveLength(50);
    expect(reported.isComplete).toBe(false);
  });

  it('says that names are missing where the cut makes two of them one', () =>
  {
    const sharedStart = 'a'.repeat(256);

    expect(toReportedNames([`${sharedStart}b`, `${sharedStart}c`])).toEqual({
      names: [sharedStart],
      isComplete: false,
    });
  });
});

describe('buildNoVerdictAnswer', () =>
{
  it('gives the reason within the bound of the contract', () =>
  {
    expect(buildNoVerdictAnswer(`${'a'.repeat(4095)}𝓁`)).toEqual({
      state: 'undecided',
      cause: { kind: 'no-verdict', message: 'a'.repeat(4095) },
    });
  });
});
