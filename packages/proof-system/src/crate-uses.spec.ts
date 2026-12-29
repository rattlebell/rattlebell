import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { readCrateUses } from './crate-uses.ts';

const packageName = packageNameSchema.parse('acme__http');

describe('readCrateUses', () =>
{
  it('names each internal crate of the package once, by the line of its first place', () =>
  {
    const text = `
// acme__http___wire
use acme__http___codec as codec;

fn send() requires { acme__http___frame.isWhole } { acme__http___codec::send("acme__http___text") }
`;

    expect(readCrateUses({ text: text, language: 'rattle', packageName: packageName })).toEqual([
      { name: 'acme__http___codec', line: 3 },
      { name: 'acme__http___frame', line: 5 },
    ]);
  });

  it('reads the logic of a proof', () =>
  {
    const text = 'module Rattle.acme__http.Lib\n{- acme__http___wire -}\nuse Rattle.acme__http___codec.frame\n';

    expect(readCrateUses({ text: text, language: 'antt', packageName: packageName })).toEqual([
      { name: 'acme__http___codec', line: 3 },
    ]);
  });

  it.each([
    'use acme__http;',
    'use acme__log___codec;',
    'use acme__http___codec_more_;',
  ])('finds no use in %j', (text) =>
  {
    expect(readCrateUses({ text: text, language: 'rattle', packageName: packageName })).toEqual([]);
  });
});
