import { describe, expect, it } from 'vitest';

import { parseProofRecord } from './proof-record.ts';

const digest = 'a'.repeat(64);

const recordFields = {
  format: 1,
  compiler_sha256: digest,
  kit_sha256: digest,
  programs: { proof_root: { crates: ['acme__base', 'proof_root'], files: {}, verdict: digest } },
};

describe('parseProofRecord', () =>
{
  it('reads the compiler, and the crates and the verdict of each program', () =>
  {
    expect(parseProofRecord(JSON.stringify(recordFields))).toEqual({
      success: true,
      value: {
        format: 1,
        compiler_sha256: digest,
        programs: { proof_root: { crates: ['acme__base', 'proof_root'], verdict: digest } },
      },
    });
  });

  it('fails where the tool wrote none', () =>
  {
    expect(parseProofRecord(null)).toEqual({ success: false, error: 'the tool wrote no record of the proof' });
  });

  it.each([
    { title: 'no JSON', text: '{' },
    { title: 'of another format', text: JSON.stringify({ ...recordFields, format: 2 }) },
    { title: 'without a compiler', text: JSON.stringify({ ...recordFields, compiler_sha256: null }) },
    {
      title: 'without the crates of a program',
      text: JSON.stringify({ ...recordFields, programs: { app: { verdict: digest } } }),
    },
    {
      title: 'with a verdict that is no SHA-256',
      text: JSON.stringify({ ...recordFields, programs: { app: { crates: ['app'], verdict: 'proved' } } }),
    },
  ])('fails where the text is $title', (testCase) =>
  {
    expect(parseProofRecord(testCase.text)).toEqual({
      success: false,
      error: 'the record of the proof has a form that is not known',
    });
  });
});
