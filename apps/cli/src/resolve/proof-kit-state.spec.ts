import { describe, expect, it } from 'vitest';

import type { Integrity } from '@rattlebell/contract/versions';
import type { ProofKitState, StandingProofKit } from './proof-kit-state.ts';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import { findProofKitState } from './proof-kit-state.ts';

const LISTED_INTEGRITY: Integrity = computeIntegrity(Buffer.from('the listed kit'));
const OTHER_INTEGRITY: Integrity = computeIntegrity(Buffer.from('a kit built before'));

const STATE_CASES: {
  label: string;
  listedIntegrity: Integrity | null;
  standing: StandingProofKit | null;
  state: ProofKitState;
}[] = [
  { label: 'none listed and none standing', listedIntegrity: null, standing: null, state: 'none' },
  { label: 'listed and none standing', listedIntegrity: LISTED_INTEGRITY, standing: null, state: 'not-installed' },
  {
    label: 'standing complete with the listed integrity',
    listedIntegrity: LISTED_INTEGRITY,
    standing: { recordedIntegrity: LISTED_INTEGRITY, isComplete: true },
    state: 'installed',
  },
  {
    label: 'standing with another recorded integrity',
    listedIntegrity: LISTED_INTEGRITY,
    standing: { recordedIntegrity: OTHER_INTEGRITY, isComplete: true },
    state: 'outdated',
  },
  {
    label: 'standing without a record',
    listedIntegrity: LISTED_INTEGRITY,
    standing: { recordedIntegrity: null, isComplete: true },
    state: 'outdated',
  },
  {
    label: 'standing incomplete with the listed integrity',
    listedIntegrity: LISTED_INTEGRITY,
    standing: { recordedIntegrity: LISTED_INTEGRITY, isComplete: false },
    state: 'incomplete',
  },
  {
    label: 'standing incomplete with another recorded integrity',
    listedIntegrity: LISTED_INTEGRITY,
    standing: { recordedIntegrity: OTHER_INTEGRITY, isComplete: false },
    state: 'incomplete',
  },
  {
    label: 'standing complete while none is listed',
    listedIntegrity: null,
    standing: { recordedIntegrity: OTHER_INTEGRITY, isComplete: true },
    state: 'unlisted',
  },
  {
    label: 'standing incomplete while none is listed',
    listedIntegrity: null,
    standing: { recordedIntegrity: null, isComplete: false },
    state: 'unlisted',
  },
];

describe('findProofKitState', () =>
{
  it.each(STATE_CASES)('answers $state for a kit $label', (testCase) =>
  {
    expect(findProofKitState({ listedIntegrity: testCase.listedIntegrity, standing: testCase.standing })).toBe(
      testCase.state,
    );
  });
});
