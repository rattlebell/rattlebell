import { specCompiler, specOtherCompiler } from '@rattlebell/contract/package-document.fixtures';
import { describe, expect, it } from 'vitest';

import type { ContractChange, FunctionChangeDetail } from './contract-change.ts';

import { describeComparedCompilers, describeContractChange } from './comparison-text.ts';

// The specs of the output of bell pin the words. This one holds what that output does not show.

const buildSpecChange = (detail: FunctionChangeDetail, canStemFromCompilers = false): ContractChange =>
{
  return {
    subject: 'function',
    path: '<acme__slots::Slot<U>>::put',
    tier: 'unknown',
    beforePlace: { path: 'src/lib.rt', line: 4, column: 5 },
    afterPlace: { path: 'src/lib.rt', line: 4, column: 5 },
    detail: detail,
    canStemFromCompilers: canStemFromCompilers,
  };
};

describe('describeContractChange', () =>
{
  it.each<{ title: string; detail: FunctionChangeDetail; before: string | null; after: string | null; }>([
    {
      title: 'both texts of a part as the package writes them',
      detail: {
        kind: 'part-changed',
        part: { kind: 'clause', name: 'ensures' },
        reading: 'written',
        before: 'result ≡ x\n\t-- one way',
        after: 'result ≡ "👩‍🚀"',
      },
      before: 'result ≡ x\n\t-- one way',
      after: 'result ≡ "👩‍🚀"',
    },
    {
      title: 'no text before a new part',
      detail: { kind: 'part-added', part: { kind: 'clause', name: 'requires' }, after: 'n > 0' },
      before: null,
      after: 'n > 0',
    },
    {
      title: 'no text after a part that is gone',
      detail: { kind: 'part-removed', part: { kind: 'clause', name: 'requires' }, before: 'n > 0' },
      before: 'n > 0',
      after: null,
    },
    {
      title: 'the path before, where a renamed parameter changed it',
      detail: {
        kind: 'generics-renamed',
        pathBefore: '<acme__slots::Slot<T>>::put',
        renames: [{ before: 'T', after: 'U' }],
      },
      before: '<acme__slots::Slot<T>>::put',
      after: null,
    },
    {
      title: 'the steps of the promise on IO in words',
      detail: { kind: 'promise-changed', promise: 'io', before: 'no-io', after: 'confined' },
      before: 'no system call',
      after: 'only the IO its clauses state',
    },
    {
      title: 'no text for a function that is gone',
      detail: { kind: 'removed' },
      before: null,
      after: null,
    },
  ])('gives $title', ({ detail, before, after }) =>
  {
    expect(describeContractChange(buildSpecChange(detail))).toMatchObject({ before: before, after: after });
  });

  it('names the compiler as a cause only where the change can stem from it', () =>
  {
    expect(describeContractChange(buildSpecChange({ kind: 'removed' }, true)).compilerCause).toBe(
      'perhaps because another compiler read it',
    );
    expect(describeContractChange(buildSpecChange({ kind: 'removed' })).compilerCause).toBeNull();
  });
});

describe('describeComparedCompilers', () =>
{
  it('names both compilers, and none where one read both versions', () =>
  {
    expect(describeComparedCompilers(specCompiler, specOtherCompiler)).toMatch(/^Read by .+ before, and by .+ now$/u);
    expect(describeComparedCompilers(specCompiler, specCompiler)).toBeNull();
  });
});
