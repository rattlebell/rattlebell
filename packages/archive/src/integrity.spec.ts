import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import {
  buildStreamIntegrityHasher,
  computeIntegrity,
  computeJsonIntegrity,
  computeSizedIntegrity,
  sha256HexToIntegrity,
} from './integrity.ts';

const ABC_INTEGRITY = 'sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=';
const ABC_SHA256_HEX = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

describe('computeSizedIntegrity', () =>
{
  it('answers the integrity of the bytes, and their count in place of that of the characters', () =>
  {
    const bytes = Buffer.from('é');

    expect(computeSizedIntegrity(bytes)).toEqual({ integrity: computeIntegrity(bytes), sizeBytes: 2 });
  });
});

describe('computeIntegrity', () =>
{
  it('answers the SHA-256 of the bytes in base64 behind sha256-', () =>
  {
    expect(computeIntegrity(Buffer.from('abc'))).toBe(ABC_INTEGRITY);
  });
});

describe('computeJsonIntegrity', () =>
{
  it('answers the integrity of the JSON without white space, in UTF-8', () =>
  {
    const value = { name: 'é', parts: [1, true, null, { a: 'b' }] };

    expect(computeJsonIntegrity(value)).toBe(
      computeIntegrity(Buffer.from('{"name":"é","parts":[1,true,null,{"a":"b"}]}', 'utf8')),
    );
  });

  it('answers another one for each split of the same characters, and for each order of the fields', () =>
  {
    const integrities = [
      computeJsonIntegrity(['ab', 'c']),
      computeJsonIntegrity(['a', 'bc']),
      computeJsonIntegrity(['a","bc']),
      computeJsonIntegrity({ a: 1, b: 2 }),
      computeJsonIntegrity({ b: 2, a: 1 }),
    ];

    expect(new Set(integrities).size).toBe(integrities.length);
  });
});

describe('sha256HexToIntegrity', () =>
{
  it('answers the integrity of the digest sha256sum prints', () =>
  {
    expect(sha256HexToIntegrity(ABC_SHA256_HEX)).toBe(ABC_INTEGRITY);
  });

  it.each([ABC_SHA256_HEX.toUpperCase(), 'ba78', ''])('throws for %j', (hex) =>
  {
    expect(() => sha256HexToIntegrity(hex)).toThrow('64 hex digits');
  });
});

describe('buildStreamIntegrityHasher', () =>
{
  it('answers the running byte count of each chunk and the integrity of the chunks as of the bytes whole', () =>
  {
    const hasher = buildStreamIntegrityHasher();

    expect([hasher.update(Buffer.from('a')), hasher.update(Buffer.from('bc'))]).toEqual([1, 3]);
    expect(hasher.finish()).toEqual({ integrity: ABC_INTEGRITY, sizeBytes: 3 });
  });
});
