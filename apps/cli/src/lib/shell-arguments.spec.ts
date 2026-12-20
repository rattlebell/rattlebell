import { describe, expect, it } from 'vitest';

import { quotePosixShellText, quoteShellArgument } from './shell-arguments.ts';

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
    ['$RATTLE_HOME', `'$RATTLE_HOME'`],
    ['', `''`],
  ])('writes %s as %s', (argument, quoted) =>
  {
    expect(quoteShellArgument(argument)).toBe(quoted);
  });
});
