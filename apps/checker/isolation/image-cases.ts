import type { CheckerUser } from '../src/checker/user.ts';

const holdNothingYet = (): Promise<void> =>
{
  return Promise.reject(new Error('This case is not written yet.'));
};

// What the built image promises, each case run as root in it through the code of the checker. A name goes into the
// recipe, so a case that promises something else takes a new one.
export const imageCases: Record<string, (user: CheckerUser) => Promise<void>> = {
  'checker-has-its-own-ids-and-no-other-group': holdNothingYet,
  'checker-cannot-read-the-environment-of-root': holdNothingYet,
  'no-process-of-checker-outlives-its-end': holdNothingYet,
  'image-holds-no-setuid-or-setgid-binary': holdNothingYet,
  'checker-can-change-nothing-root-runs': holdNothingYet,
  'runner-drops-the-prover-and-takes-files-of-checker-alone': holdNothingYet,
};
