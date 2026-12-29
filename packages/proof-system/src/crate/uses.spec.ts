import { internalCrateNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { readCrateUses } from './uses.ts';

const names = ['acme__http___codec', 'acme__http___frame', 'acme__http___wire'].map((name) =>
{
  return internalCrateNameSchema.parse(name);
});

describe('readCrateUses', () =>
{
  it('names each of the crates once, by the line of its first place', () =>
  {
    const text = `
// acme__http___wire
use r#acme__http___codec as codec;

fn send() requires { acme__http___frame.isWhole } { acme__http___codec::send("acme__http___text") }
`;

    expect(readCrateUses({ text: text, language: 'rattle', names: names })).toEqual([
      { name: 'acme__http___codec', line: 3 },
      { name: 'acme__http___frame', line: 5 },
    ]);
  });

  it('reads the logic of a proof', () =>
  {
    const text = `module Rattle.acme__http.Lib
{- acme__http___wire -}
open import Rattle.acme__http___codec.specs
size : Rattle.«acme__http___frame».Size
`;

    expect(readCrateUses({ text: text, language: 'antt', names: names })).toEqual([
      { name: 'acme__http___codec', line: 3 },
      { name: 'acme__http___frame', line: 4 },
    ]);
  });

  it('reads the block behind a name that elsewhere starts a clause as code', () =>
  {
    const text = `while !canceled {\n    print('"');\n    acme__http___codec::send();\n}\n`;

    expect(readCrateUses({ text: text, language: 'rattle', names: names })).toEqual([
      { name: 'acme__http___codec', line: 3 },
    ]);
  });

  it('ends a name of Rattle at a hyphen', () =>
  {
    expect(readCrateUses({ text: 'x-acme__http___wire::SIZE', language: 'rattle', names: names })).toEqual([
      { name: 'acme__http___wire', line: 1 },
    ]);
  });

  it.each([
    '',
    'if !canceled {\n    // acme__http___codec\n}\n',
    'use acme__http;',
    'use acme__log___codec;',
    'use acme__http___text;',
    'use acme__http___codec_more_;',
    'use my_acme__http___codec;',
    'use acme__http___codecé;',
    'use acme__http___codec___wire;',
  ])('finds no use in %j', (text) =>
  {
    expect(readCrateUses({ text: text, language: 'rattle', names: names })).toEqual([]);
  });

  it.each([
    'acme__http___codec-total : Nat',
    `acme__http___codec' : Nat`,
    'x-acme__http___codec : Nat',
    'acme__http___codec→acme__http___wire : Nat',
  ])('takes %j for another name of AnTT', (text) =>
  {
    expect(readCrateUses({ text: text, language: 'antt', names: names })).toEqual([]);
  });
});
