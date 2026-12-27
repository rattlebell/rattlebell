const holdNothingYet = (): Promise<void> =>
{
  return Promise.reject(new Error('This case is not written yet.'));
};

// What the runner promises of each check, on any machine and without root. A name goes into the recipe, so a case that
// promises something else takes a new one.
export const runnerCases: Record<string, () => Promise<void>> = {
  'prover-gets-an-allowlisted-environment': holdNothingYet,
  'processes-end-before-anything-is-taken': holdNothingYet,
  'nothing-is-taken-while-processes-live-on': holdNothingYet,
  'no-link-is-taken-for-a-program': holdNothingYet,
  'no-file-of-another-owner-is-taken-for-a-program': holdNothingYet,
  'no-file-above-the-bound-is-taken-for-a-program': holdNothingYet,
};
