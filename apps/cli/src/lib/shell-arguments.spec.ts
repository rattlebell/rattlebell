import { describe, expect, it } from 'vitest';

import { listOptionWords, quotePosixShellText, quoteShellArgument } from './shell-arguments.ts';

describe('quotePosixShellText', () =>
{
  it('quotes the text, closing the quote around each single quote inside', () =>
  {
    expect(quotePosixShellText(`the project's widgets`)).toBe(`'the project'\\''s widgets'`);
  });
});

describe('quoteShellArgument', () =>
{
  it.each([
    ['foo@^1.2.0', 'foo@^1.2.0'],
    ['@acme/foo@~1.2.0', '@acme/foo@~1.2.0'],
    ['--target=wasm32,x86_64:1.0.0+build', '--target=wasm32,x86_64:1.0.0+build'],
    ['gamma@>=1.0.0', `'gamma@>=1.0.0'`],
    ['gamma@1.x || 2.x', `'gamma@1.x || 2.x'`],
    ['~/rattle', `'~/rattle'`],
    ['$HOME', `'$HOME'`],
    ['', `''`],
  ])('writes %s as %s', (argument, quoted) =>
  {
    expect(quoteShellArgument(argument)).toBe(quoted);
  });
});

describe('listOptionWords', () =>
{
  it('writes the options a call has in their order, each value quoted, and leaves the others out', () =>
  {
    const options = {
      'yes': true,
      'allow-young': false,
      'bin': 'my program',
      'target': null,
      'registry': 'https://r.test',
    };

    expect(listOptionWords(options)).toEqual(['--yes', '--bin', `'my program'`, '--registry', 'https://r.test']);
  });
});
