import type { PackageName } from '@rattlebell/contract/names';
import type { TestAnswer, TestTarget } from '@rattlebell/proof-system/proof-system';

import type { Command } from '../command.ts';
import type { KnownProof } from '../resolve/known-proof.ts';

export type TestResult = {
  name: PackageName;
  // What the call asked for: null for every target, and for every name.
  target: TestTarget | null;
  nameFilter: string | null;
  durationMs: number;
  counts: {
    passed: number;
    failed: number;
    leftOut: number;
  };
  tests: TestAnswer[];
  // null where bell knows of no proof of these sources.
  proof: Pick<KnownProof, 'provedBy' | 'packages'> | null;
};

export const testCommand: Command<'test', TestResult> = {
  run: () =>
  {
    return Promise.reject(new Error('Nothing runs a test yet.'));
  },
  blocks: () =>
  {
    return [];
  },
  exitStatus: (result) =>
  {
    return result.counts.failed > 0 ? 2 : 0;
  },
};
