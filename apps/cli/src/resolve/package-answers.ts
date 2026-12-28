import type { CrateAnswer } from '@rattlebell/proof-system/proof-system';

export const isEveryPackageAccepted = (packages: CrateAnswer[]): boolean =>
{
  return packages.every((crate) => crate.answer.state === 'accepted');
};

// Nothing is wrong with such a package, and a run that does not end at another one decides it.
export const isUnreachedPackage = (crate: CrateAnswer): boolean =>
{
  return crate.answer.state === 'undecided' && crate.answer.cause.kind === 'not-reached';
};

export const isTimedOutPackage = (crate: CrateAnswer): boolean =>
{
  return crate.answer.state === 'undecided' && crate.answer.cause.kind === 'timed-out';
};
